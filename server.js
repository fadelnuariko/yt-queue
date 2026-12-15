require('dotenv').config();

const http = require('http');
const fs = require('fs');
const crypto = require('crypto');
const os = require('os');
const path = require('path');
const express = require('express');
const { Server } = require('socket.io');
const QRCode = require('qrcode');

const { extractVideoId, fetchVideoMetadata, searchYouTube } = require('./lib/youtube');
const { RoomManager } = require('./lib/store');

const PORT = Number(process.env.PORT) || 3000;

// Owner / Admin: one master PIN that can manage every room (disabled when empty)
const ADMIN_PIN = String(process.env.ADMIN_PIN || '').trim();

// Auto-delete rooms that have been idle (no one connected) for N minutes. 0 = disabled.
const ROOM_IDLE_MINUTES = Math.max(0, Number(process.env.ROOM_IDLE_MINUTES) || 0);
const PROTECTED_ROOMS = new Set(
  String(process.env.PROTECTED_ROOMS ?? 'utama')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
);
const SERVER_STARTED_AT = Date.now();

const app = express();
app.set('trust proxy', 1);
app.use(express.json());
// index: false so GET / is served by our Lobby route instead of public/index.html
app.use(express.static(path.join(__dirname, 'public'), { index: false }));

const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: true,
    methods: ['GET', 'POST'],
  },
  pingTimeout: 30000,
  pingInterval: 15000,
});

const manager = new RoomManager();

// socket.id -> { roomId: string | null, clientId: string, name: string, isHost: boolean }
const socketMeta = new Map();

const TUNNEL_URL_FILE = path.join(__dirname, 'data', 'tunnel-url.txt');

function getActiveTunnelUrl() {
  try {
    if (!fs.existsSync(TUNNEL_URL_FILE)) return '';
    const url = fs.readFileSync(TUNNEL_URL_FILE, 'utf8').trim();
    return /^https:\/\/[^\s]+$/i.test(url) ? url : '';
  } catch {
    return '';
  }
}

function getLanUrls() {
  const interfaces = os.networkInterfaces();
  const urls = [];
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name] || []) {
      if (iface.family === 'IPv4' && !iface.internal) {
        urls.push(`http://${iface.address}:${PORT}`);
      }
    }
  }
  return urls;
}

function getRoomListenersCount(roomId) {
  const uniqueRemotes = new Set();
  for (const [sid, info] of socketMeta.entries()) {
    if (info.roomId === roomId && !info.isHost) {
      uniqueRemotes.add(info.clientId || sid);
    }
  }
  return uniqueRemotes.size;
}

function getRoomHostSocketIds(roomId) {
  const ids = [];
  for (const [sid, info] of socketMeta.entries()) {
    if (info.roomId === roomId && info.isHost) {
      ids.push(sid);
    }
  }
  return ids;
}

function syncRoomHostConnected(roomId) {
  const room = manager.getRoom(roomId);
  if (!room) return;
  const connected = getRoomHostSocketIds(roomId).length > 0;
  manager.updatePlayback(roomId, { hostConnected: connected });
}

function broadcastLobby() {
  io.to('lobby').emit('lobby:update', manager.getLobbySummary(getRoomListenersCount));
}

function broadcastRoomState(roomId) {
  const room = manager.getRoom(roomId);
  if (!room) return;

  const listeners = getRoomListenersCount(roomId);
  const publicState = manager.getPublicRoomState(roomId, listeners, false);
  const hostState = manager.getPublicRoomState(roomId, listeners, true);

  for (const [sid, info] of socketMeta.entries()) {
    if (info.roomId === roomId) {
      io.to(sid).emit('state:update', info.isHost ? hostState : publicState);
    }
  }
  broadcastLobby();
}

function broadcastRoomToast(roomId, message, type = 'info') {
  io.to(`room:${roomId}`).emit('toast', { message, type, ts: Date.now() });
}

function emitHostLoadTrack(roomId) {
  const room = manager.getRoom(roomId);
  if (!room) return;
  for (const sid of getRoomHostSocketIds(roomId)) {
    io.to(sid).emit('host:loadTrack', { track: room.currentTrack });
  }
}

function requireRoomMember(socket, cb) {
  const info = socketMeta.get(socket.id);
  if (!info || !info.roomId || !manager.getRoom(info.roomId)) {
    if (typeof cb === 'function') {
      cb({ ok: false, error: 'Kamu belum bergabung ke ruangan yang valid.' });
    }
    return null;
  }
  return info;
}

function requireHost(socket, cb) {
  const info = requireRoomMember(socket, cb);
  if (!info) return null;
  if (!info.isHost) {
    if (typeof cb === 'function') {
      cb({ ok: false, error: 'Akses ditolak. Hanya Host/Admin ruangan ini yang bisa melakukan aksi ini.' });
    }
    return null;
  }
  return info;
}

function touchRoom(roomId) {
  const room = manager.getRoom(roomId);
  if (room) room.lastActivityAt = Date.now();
}

function leaveCurrentRoom(socket) {
  const info = socketMeta.get(socket.id);
  if (!info || !info.roomId) return;
  const prevRoomId = info.roomId;
  socket.leave(`room:${prevRoomId}`);
  info.roomId = null;
  info.isHost = false;
  touchRoom(prevRoomId);
  syncRoomHostConnected(prevRoomId);
  broadcastRoomState(prevRoomId);
}

function roomHasConnections(roomId) {
  for (const meta of socketMeta.values()) {
    if (meta.roomId === roomId) return true;
  }
  return false;
}

/**
 * Deletes a room, notifies everyone inside it, and detaches their sockets.
 * reason: 'host' | 'admin' | 'idle'
 */
function destroyRoom(roomId, reason = 'host') {
  const result = manager.deleteRoom(roomId);
  if (!result.ok) return result;

  io.to(`room:${roomId}`).emit('room:deleted', {
    roomId,
    name: result.deleted.name,
    reason,
  });

  for (const [sid, meta] of socketMeta.entries()) {
    if (meta.roomId === roomId) {
      meta.roomId = null;
      meta.isHost = false;
      const targetSocket = io.sockets.sockets.get(sid);
      if (targetSocket) targetSocket.leave(`room:${roomId}`);
    }
  }

  broadcastLobby();
  return result;
}

function getIdleExpiresAt(room) {
  if (ROOM_IDLE_MINUTES <= 0 || PROTECTED_ROOMS.has(room.id) || roomHasConnections(room.id)) {
    return null;
  }
  const lastActive = Math.max(room.lastActivityAt || room.createdAt || 0, SERVER_STARTED_AT);
  return lastActive + ROOM_IDLE_MINUTES * 60 * 1000;
}

// --- Brute-force protection for Host PIN & Owner PIN ---

const AUTH_MAX_FAILS = 8;
const AUTH_WINDOW_MS = 10 * 60 * 1000;
const AUTH_LOCK_MS = 10 * 60 * 1000;
const authFailures = new Map(); // key -> { count, firstAt, lockedUntil }

function safeEqual(a, b) {
  const ba = Buffer.from(String(a), 'utf8');
  const bb = Buffer.from(String(b), 'utf8');
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function isAdminPin(pin) {
  return Boolean(ADMIN_PIN) && typeof pin === 'string' && safeEqual(pin.trim(), ADMIN_PIN);
}

function getLockRemainingMs(key) {
  const entry = authFailures.get(key);
  if (!entry || !entry.lockedUntil) return 0;
  return Math.max(0, entry.lockedUntil - Date.now());
}

function registerAuthFailure(key) {
  const now = Date.now();
  let entry = authFailures.get(key);
  if (!entry || now - entry.firstAt > AUTH_WINDOW_MS) {
    entry = { count: 0, firstAt: now, lockedUntil: 0 };
  }
  entry.count += 1;
  if (entry.count >= AUTH_MAX_FAILS) {
    entry.lockedUntil = now + AUTH_LOCK_MS;
  }
  authFailures.set(key, entry);
}

function lockMessage(ms) {
  const mins = Math.max(1, Math.ceil(ms / 60000));
  return `Terlalu banyak percobaan PIN salah. Coba lagi dalam ${mins} menit.`;
}

function clientKeyFromSocket(socket) {
  const xff = socket.handshake.headers['x-forwarded-for'];
  return (xff ? String(xff).split(',')[0].trim() : socket.handshake.address) || socket.id;
}

function requireAdmin(req, res, next) {
  if (!ADMIN_PIN) {
    return res.status(503).json({
      ok: false,
      adminDisabled: true,
      error: 'Mode Owner belum aktif. Isi ADMIN_PIN di file .env server lalu restart aplikasi.',
    });
  }

  const key = `admin:${req.ip}`;
  const lockedMs = getLockRemainingMs(key);
  if (lockedMs > 0) {
    return res.status(429).json({ ok: false, locked: true, error: lockMessage(lockedMs) });
  }

  if (!isAdminPin(req.get('x-admin-pin') || '')) {
    registerAuthFailure(key);
    return res.status(401).json({ ok: false, error: 'PIN Owner salah.' });
  }

  authFailures.delete(key);
  return next();
}

function getAdminRoomList() {
  return Array.from(manager.rooms.values()).map((r) => ({
    id: r.id,
    name: r.name,
    passcode: r.passcode,
    hostPin: r.hostPin,
    hostConnected: getRoomHostSocketIds(r.id).length > 0,
    isPlaying: Boolean(r.playback.isPlaying && r.currentTrack),
    currentTrack: r.currentTrack
      ? { title: r.currentTrack.title, author: r.currentTrack.author, thumbnail: r.currentTrack.thumbnail }
      : null,
    queueLength: r.queue.length,
    historyLength: r.history.length,
    activeListeners: getRoomListenersCount(r.id),
    createdAt: r.createdAt,
    lastActivityAt: r.lastActivityAt,
    protected: PROTECTED_ROOMS.has(r.id),
    idleExpiresAt: getIdleExpiresAt(r),
  }));
}

// --- Page Routes ---

app.get('/', (_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'lobby.html'));
});

app.get('/host', (_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'lobby.html'));
});

app.get('/r/:roomId', (_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.get('/host/:roomId', (_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'host.html'));
});

app.get('/admin', (_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'admin.html'));
});

// --- REST API ---

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    uptime: Math.floor(process.uptime()),
    roomCount: manager.rooms.size,
    maxRooms: manager.maxRooms,
  });
});

app.get('/api/rooms', (_req, res) => {
  res.json(manager.getLobbySummary(getRoomListenersCount));
});

app.get('/api/rooms/:roomId/info', (req, res) => {
  const room = manager.getRoom(req.params.roomId);
  if (!room) {
    return res.status(404).json({ ok: false, error: 'Ruangan tidak ditemukan.' });
  }
  return res.json({
    ok: true,
    id: room.id,
    name: room.name,
    hasPasscode: Boolean(room.passcode),
    hostConnected: Boolean(room.playback.hostConnected),
    queueLength: room.queue.length,
    activeListeners: getRoomListenersCount(room.id),
  });
});

app.post('/api/rooms', (req, res) => {
  const { name, passcode, hostPin, usePasscode = true } = req.body || {};
  const result = manager.createRoom({ name, passcode, hostPin, usePasscode });
  if (!result.ok) {
    return res.status(400).json(result);
  }

  broadcastLobby();
  const room = result.room;
  return res.status(201).json({
    ok: true,
    room: {
      id: room.id,
      name: room.name,
      passcode: room.passcode,
      hasPasscode: Boolean(room.passcode),
    },
  });
});

app.post('/api/rooms/lookup', (req, res) => {
  const input = String(req.body?.passcode || '').trim();
  if (!input) {
    return res.status(400).json({ ok: false, error: 'Masukkan passcode atau kode ruangan.' });
  }

  // Exact passcode match across all rooms
  const upper = input.toUpperCase();
  for (const room of manager.rooms.values()) {
    if (room.passcode && room.passcode.toUpperCase() === upper) {
      return res.json({
        ok: true,
        roomId: room.id,
        name: room.name,
        passcode: room.passcode,
      });
    }
  }

  // Open room (no passcode) matched by roomId
  const byId = manager.getRoom(input.toLowerCase());
  if (byId && !byId.passcode) {
    return res.json({
      ok: true,
      roomId: byId.id,
      name: byId.name,
      passcode: '',
    });
  }

  return res.status(404).json({
    ok: false,
    error: 'Passcode ruangan tidak ditemukan. Cek kembali kode dari Host ruangan.',
  });
});

app.get('/api/network-info', (req, res) => {
  const forwardedProto = req.headers['x-forwarded-proto'];
  const proto = forwardedProto ? String(forwardedProto).split(',')[0].trim() : req.protocol;
  const hostHeader = req.headers['x-forwarded-host'] || req.headers.host || `localhost:${PORT}`;
  const requestOrigin = `${proto}://${hostHeader}`;
  const room = req.query.roomId ? manager.getRoom(String(req.query.roomId)) : null;

  res.json({
    port: PORT,
    lanUrls: getLanUrls(),
    requestOrigin,
    publicUrl: room?.settings?.publicUrl || process.env.PUBLIC_URL || '',
    tunnelUrl: getActiveTunnelUrl(),
  });
});

app.get('/api/search', async (req, res) => {
  const q = String(req.query.q || '').trim();
  if (q.length < 2) {
    return res.status(400).json({ ok: false, error: 'Ketik minimal 2 karakter untuk mencari lagu.' });
  }
  const musicOnly = req.query.music !== '0' && req.query.music !== 'false';
  const room = req.query.roomId ? manager.getRoom(String(req.query.roomId)) : null;

  try {
    const { source, cached, results } = await searchYouTube(q, { musicOnly, limit: 8 });
    const playingVid = room?.currentTrack?.videoId || null;
    const queuedVids = new Set((room?.queue || []).map((item) => item.videoId));

    const annotated = results.map((item) => ({
      ...item,
      status:
        item.videoId === playingVid
          ? 'playing'
          : queuedVids.has(item.videoId)
            ? 'queued'
            : null,
    }));

    return res.json({ ok: true, source, cached, results: annotated });
  } catch (err) {
    console.error('[GET /api/search] Error:', err.message);
    return res.status(502).json({
      ok: false,
      error: 'Gagal mencari di YouTube. Cek koneksi internet atau coba lagi.',
    });
  }
});

app.get('/api/qr', async (req, res) => {
  const target = String(req.query.url || '').trim();
  if (!/^https?:\/\/.+/i.test(target) || target.length > 500) {
    return res.status(400).json({ ok: false, error: 'URL tidak valid untuk QR code.' });
  }
  try {
    const svg = await QRCode.toString(target, {
      type: 'svg',
      margin: 1,
      width: 240,
      color: {
        dark: '#0f172a',
        light: '#ffffff',
      },
    });
    res.setHeader('Content-Type', 'image/svg+xml');
    res.setHeader('Cache-Control', 'no-store');
    res.send(svg);
  } catch {
    res.status(500).json({ ok: false, error: 'Gagal membuat QR code.' });
  }
});

// --- Owner / Admin API (requires x-admin-pin header) ---

app.post('/api/admin/verify', requireAdmin, (_req, res) => {
  res.json({
    ok: true,
    maxRooms: manager.maxRooms,
    idleMinutes: ROOM_IDLE_MINUTES,
    protectedRooms: Array.from(PROTECTED_ROOMS),
  });
});

app.get('/api/admin/rooms', requireAdmin, (_req, res) => {
  res.json({
    ok: true,
    maxRooms: manager.maxRooms,
    idleMinutes: ROOM_IDLE_MINUTES,
    protectedRooms: Array.from(PROTECTED_ROOMS),
    rooms: getAdminRoomList(),
  });
});

app.patch('/api/admin/rooms/:roomId', requireAdmin, (req, res) => {
  const room = manager.getRoom(req.params.roomId);
  if (!room) return res.status(404).json({ ok: false, error: 'Ruangan tidak ditemukan.' });

  const { name, passcode, hostPin } = req.body || {};
  const patch = {};
  if (typeof name === 'string') patch.name = name;
  if (typeof passcode === 'string') patch.passcode = passcode;
  if (typeof hostPin === 'string' && hostPin.trim()) patch.hostPin = hostPin;

  const result = manager.updateRoomMeta(room.id, patch);
  if (!result.ok) return res.status(400).json(result);

  broadcastRoomState(room.id);
  return res.json({ ok: true });
});

app.delete('/api/admin/rooms/:roomId', requireAdmin, (req, res) => {
  const result = destroyRoom(String(req.params.roomId || '').toLowerCase(), 'admin');
  if (!result.ok) return res.status(404).json(result);
  console.log(`[Admin] Room "${result.deleted.name}" (${result.deleted.id}) deleted by owner`);
  return res.json({ ok: true });
});

// --- Socket.IO ---

io.on('connection', (socket) => {
  socketMeta.set(socket.id, {
    roomId: null,
    clientId: socket.id,
    name: 'Tamu',
    isHost: false,
  });

  socket.on('lobby:subscribe', () => {
    socket.join('lobby');
    socket.emit('lobby:update', manager.getLobbySummary(getRoomListenersCount));
  });

  // Join a specific room as Remote colleague
  socket.on('room:join', (payload = {}, cb) => {
    const reply = typeof cb === 'function' ? cb : () => {};
    const room = manager.getRoom(payload.roomId);
    if (!room) {
      return reply({ ok: false, notFound: true, error: 'Ruangan tidak ditemukan atau sudah dihapus.' });
    }

    if (!manager.verifyRoomPasscode(room, payload.passcode)) {
      return reply({
        ok: false,
        requirePasscode: true,
        roomName: room.name,
        error: payload.passcode ? 'Passcode ruangan salah.' : 'Masukkan passcode untuk masuk ke ruangan ini.',
      });
    }

    leaveCurrentRoom(socket);

    const clientId =
      typeof payload.clientId === 'string' && payload.clientId.trim()
        ? payload.clientId.trim().slice(0, 64)
        : socket.id;
    const name = typeof payload.name === 'string' && payload.name.trim() ? payload.name.trim().slice(0, 32) : 'Tamu';

    socketMeta.set(socket.id, {
      roomId: room.id,
      clientId,
      name,
      isHost: false,
    });
    socket.join(`room:${room.id}`);
    touchRoom(room.id);

    broadcastRoomState(room.id);
    return reply({ ok: true, room: { id: room.id, name: room.name } });
  });

  socket.on('client:updateName', (payload = {}) => {
    const info = socketMeta.get(socket.id);
    if (!info) return;
    if (typeof payload.name === 'string' && payload.name.trim()) {
      info.name = payload.name.trim().slice(0, 32);
    }
  });

  // Add a YouTube link to the joined room's queue
  socket.on('queue:add', async (payload = {}, cb) => {
    const reply = typeof cb === 'function' ? cb : () => {};
    const info = requireRoomMember(socket, reply);
    if (!info) return;

    const room = manager.getRoom(info.roomId);
    try {
      const videoId = extractVideoId(payload.url);
      if (!videoId) {
        return reply({
          ok: false,
          error: 'Link YouTube tidak valid. Paste link dari youtube.com, youtu.be, atau YouTube Music.',
        });
      }

      const dup = manager.isDuplicate(room, videoId);
      if (dup.duplicate) {
        return reply({
          ok: false,
          error:
            dup.where === 'playing'
              ? 'Lagu ini sedang diputar sekarang!'
              : 'Lagu ini sudah ada di antrian! Kamu bisa klik Upvote saja.',
        });
      }

      const metadata =
        payload.metadata && payload.metadata.title
          ? {
              videoId,
              title: String(payload.metadata.title).slice(0, 200),
              author: String(payload.metadata.author || 'YouTube').slice(0, 100),
              thumbnail:
                payload.metadata.thumbnail || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
              url: `https://www.youtube.com/watch?v=${videoId}`,
            }
          : await fetchVideoMetadata(videoId);

      const result = manager.addTrack(info.roomId, {
        ...metadata,
        requestedBy: payload.requestedBy || info.name,
        requesterId: payload.clientId || info.clientId,
      });

      if (!result.ok) {
        return reply({ ok: false, error: 'Lagu ini sudah ada di antrian.' });
      }

      broadcastRoomState(info.roomId);
      if (result.startedImmediately) {
        emitHostLoadTrack(info.roomId);
        broadcastRoomToast(info.roomId, `Memutar "${result.item.title}" (request ${result.item.requestedBy})`, 'success');
      } else {
        broadcastRoomToast(info.roomId, `"${result.item.title}" ditambahkan oleh ${result.item.requestedBy}`, 'info');
      }

      return reply({ ok: true, item: result.item, startedImmediately: result.startedImmediately });
    } catch (err) {
      console.error('[queue:add] Error:', err);
      return reply({ ok: false, error: 'Gagal menambahkan lagu. Coba lagi sebentar.' });
    }
  });

  socket.on('queue:requeue', async (payload = {}, cb) => {
    const reply = typeof cb === 'function' ? cb : () => {};
    const info = requireRoomMember(socket, reply);
    if (!info) return;

    const room = manager.getRoom(info.roomId);
    const videoId = extractVideoId(payload.videoId || payload.url);
    if (!videoId) return reply({ ok: false, error: 'Video ID tidak valid.' });

    const dup = manager.isDuplicate(room, videoId);
    if (dup.duplicate) {
      return reply({
        ok: false,
        error:
          dup.where === 'playing'
            ? 'Lagu ini sedang diputar sekarang!'
            : 'Lagu ini sudah ada di antrian!',
      });
    }

    const metadata = payload.title
      ? {
          videoId,
          title: String(payload.title).slice(0, 200),
          author: String(payload.author || 'YouTube').slice(0, 100),
          thumbnail: payload.thumbnail || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
          url: `https://www.youtube.com/watch?v=${videoId}`,
        }
      : await fetchVideoMetadata(videoId);

    const result = manager.addTrack(info.roomId, {
      ...metadata,
      requestedBy: payload.requestedBy || info.name,
      requesterId: payload.clientId || info.clientId,
    });

    if (!result.ok) return reply({ ok: false, error: 'Lagu ini sudah ada di antrian.' });

    broadcastRoomState(info.roomId);
    if (result.startedImmediately) {
      emitHostLoadTrack(info.roomId);
      broadcastRoomToast(info.roomId, `Memutar lagi "${result.item.title}" (${result.item.requestedBy})`, 'success');
    } else {
      broadcastRoomToast(info.roomId, `"${result.item.title}" di-queue ulang oleh ${result.item.requestedBy}`, 'info');
    }
    return reply({ ok: true, item: result.item });
  });

  socket.on('queue:upvote', (payload = {}, cb) => {
    const reply = typeof cb === 'function' ? cb : () => {};
    const info = requireRoomMember(socket, reply);
    if (!info) return;

    const clientId = (payload.clientId || info.clientId).toString().slice(0, 64);
    const result = manager.toggleUpvote(info.roomId, payload.itemId, clientId);
    if (!result.ok) return reply({ ok: false, error: 'Lagu tidak ditemukan di antrian.' });
    broadcastRoomState(info.roomId);
    return reply({ ok: true, voted: result.voted, count: result.count });
  });

  socket.on('track:voteSkip', (payload = {}, cb) => {
    const reply = typeof cb === 'function' ? cb : () => {};
    const info = requireRoomMember(socket, reply);
    if (!info) return;

    const clientId = (payload.clientId || info.clientId).toString().slice(0, 64);
    const result = manager.toggleSkipVote(info.roomId, clientId, getRoomListenersCount(info.roomId));
    if (!result.ok) return reply({ ok: false, error: 'Tidak ada lagu yang sedang diputar.' });

    broadcastRoomState(info.roomId);
    if (result.triggered) {
      emitHostLoadTrack(info.roomId);
      broadcastRoomToast(
        info.roomId,
        `"${result.skippedTitle}" di-skip oleh voting (${result.count}/${result.threshold})!`,
        'warning'
      );
    }
    return reply(result);
  });

  // --- Host Authentication & Per-Room Admin Controls ---

  socket.on('host:auth', (payload = {}, cb) => {
    const reply = typeof cb === 'function' ? cb : () => {};
    const room = manager.getRoom(payload.roomId);
    if (!room) {
      return reply({ ok: false, notFound: true, error: 'Ruangan tidak ditemukan.' });
    }
    const authKey = `host:${clientKeyFromSocket(socket)}`;
    const lockedMs = getLockRemainingMs(authKey);
    if (lockedMs > 0) {
      return reply({ ok: false, error: lockMessage(lockedMs) });
    }

    // Owner PIN unlocks the Host page of any room
    const asOwner = isAdminPin(payload.pin);
    if (!asOwner && !manager.verifyHostPin(room, payload.pin)) {
      registerAuthFailure(authKey);
      return reply({ ok: false, error: 'PIN Host salah untuk ruangan ini.' });
    }
    authFailures.delete(authKey);

    leaveCurrentRoom(socket);

    socketMeta.set(socket.id, {
      roomId: room.id,
      clientId: `host:${socket.id}`,
      name: 'Host',
      isHost: true,
    });
    socket.join(`room:${room.id}`);
    syncRoomHostConnected(room.id);
    broadcastRoomState(room.id);
    touchRoom(room.id);
    return reply({ ok: true, asOwner, room: { id: room.id, name: room.name, passcode: room.passcode } });
  });

  socket.on('host:logout', () => {
    leaveCurrentRoom(socket);
  });

  socket.on('host:playbackSync', (payload = {}) => {
    const info = socketMeta.get(socket.id);
    if (!info || !info.isHost || !info.roomId) return;
    manager.updatePlayback(info.roomId, {
      isPlaying: Boolean(payload.isPlaying),
      currentTime: Number.isFinite(Number(payload.currentTime)) ? Number(payload.currentTime) : 0,
      duration: Number.isFinite(Number(payload.duration)) ? Number(payload.duration) : 0,
      hostConnected: true,
    });
    const room = manager.getRoom(info.roomId);
    if (room) {
      io.to(`room:${info.roomId}`).emit('playback:update', room.playback);
    }
  });

  socket.on('host:trackEnded', (payload = {}) => {
    const info = socketMeta.get(socket.id);
    if (!info || !info.isHost || !info.roomId) return;
    const room = manager.getRoom(info.roomId);
    if (!room || !room.currentTrack) return;
    if (payload.trackId && payload.trackId !== room.currentTrack.id) return;

    manager.advanceTrack(info.roomId, 'ended');
    broadcastRoomState(info.roomId);
    emitHostLoadTrack(info.roomId);
  });

  socket.on('host:trackError', (payload = {}) => {
    const info = socketMeta.get(socket.id);
    if (!info || !info.isHost || !info.roomId) return;
    const room = manager.getRoom(info.roomId);
    if (!room || !room.currentTrack) return;
    if (payload.trackId && payload.trackId !== room.currentTrack.id) return;

    const failedTitle = room.currentTrack.title;
    manager.advanceTrack(info.roomId, 'embed-error');
    broadcastRoomState(info.roomId);
    emitHostLoadTrack(info.roomId);
    broadcastRoomToast(
      info.roomId,
      `Video "${failedTitle}" tidak bisa diputar di embed (error ${payload.code || '?'}), otomatis lanjut ke berikutnya.`,
      'warning'
    );
  });

  socket.on('host:command', (payload = {}, cb) => {
    const info = requireHost(socket, cb);
    if (!info) return;
    const action = payload.action;
    if (!['play', 'pause', 'replay'].includes(action)) {
      return typeof cb === 'function' && cb({ ok: false, error: 'Perintah tidak dikenal.' });
    }
    for (const sid of getRoomHostSocketIds(info.roomId)) {
      io.to(sid).emit('host:playerCommand', { action });
    }
    if (typeof cb === 'function') cb({ ok: true });
  });

  socket.on('host:skip', (_payload, cb) => {
    const info = requireHost(socket, cb);
    if (!info) return;
    const room = manager.getRoom(info.roomId);
    if (!room?.currentTrack) {
      return typeof cb === 'function' && cb({ ok: false, error: 'Tidak ada lagu yang diputar.' });
    }
    const prevTitle = room.currentTrack.title;
    manager.advanceTrack(info.roomId, 'host-skip');
    broadcastRoomState(info.roomId);
    emitHostLoadTrack(info.roomId);
    broadcastRoomToast(info.roomId, `Host melewati "${prevTitle}"`, 'info');
    if (typeof cb === 'function') cb({ ok: true });
  });

  socket.on('host:remove', (payload = {}, cb) => {
    const info = requireHost(socket, cb);
    if (!info) return;
    const result = manager.removeFromQueue(info.roomId, payload.itemId);
    if (!result.ok) return typeof cb === 'function' && cb({ ok: false, error: 'Item tidak ditemukan.' });
    broadcastRoomState(info.roomId);
    broadcastRoomToast(info.roomId, `Host menghapus "${result.removed.title}" dari antrian`, 'info');
    if (typeof cb === 'function') cb({ ok: true });
  });

  socket.on('host:moveTop', (payload = {}, cb) => {
    const info = requireHost(socket, cb);
    if (!info) return;
    const result = manager.moveToTop(info.roomId, payload.itemId);
    if (!result.ok) return typeof cb === 'function' && cb({ ok: false, error: 'Item tidak ditemukan.' });
    broadcastRoomState(info.roomId);
    broadcastRoomToast(info.roomId, `"${result.item.title}" dipindah ke urutan #1`, 'info');
    if (typeof cb === 'function') cb({ ok: true });
  });

  socket.on('host:playNow', (payload = {}, cb) => {
    const info = requireHost(socket, cb);
    if (!info) return;
    const result = manager.playQueuedNow(info.roomId, payload.itemId);
    if (!result.ok) return typeof cb === 'function' && cb({ ok: false, error: 'Item tidak ditemukan.' });
    broadcastRoomState(info.roomId);
    emitHostLoadTrack(info.roomId);
    broadcastRoomToast(info.roomId, `Host memutar "${result.current.title}" sekarang`, 'success');
    if (typeof cb === 'function') cb({ ok: true });
  });

  socket.on('host:clearQueue', (_payload, cb) => {
    const info = requireHost(socket, cb);
    if (!info) return;
    manager.clearQueue(info.roomId);
    broadcastRoomState(info.roomId);
    broadcastRoomToast(info.roomId, 'Host mengosongkan antrian', 'warning');
    if (typeof cb === 'function') cb({ ok: true });
  });

  socket.on('host:clearHistory', (_payload, cb) => {
    const info = requireHost(socket, cb);
    if (!info) return;
    manager.clearHistory(info.roomId);
    broadcastRoomState(info.roomId);
    broadcastRoomToast(info.roomId, 'Host membersihkan history lagu', 'info');
    if (typeof cb === 'function') cb({ ok: true });
  });

  socket.on('host:updateSettings', (payload = {}, cb) => {
    const info = requireHost(socket, cb);
    if (!info) return;
    const settings = manager.updateSettings(info.roomId, payload);
    broadcastRoomState(info.roomId);
    if (typeof cb === 'function') cb({ ok: true, settings });
  });

  socket.on('host:updateRoomMeta', (payload = {}, cb) => {
    const info = requireHost(socket, cb);
    if (!info) return;
    const result = manager.updateRoomMeta(info.roomId, payload);
    if (!result.ok) {
      return typeof cb === 'function' && cb(result);
    }
    broadcastRoomState(info.roomId);
    if (typeof cb === 'function') {
      cb({
        ok: true,
        room: {
          id: result.room.id,
          name: result.room.name,
          passcode: result.room.passcode,
        },
      });
    }
  });

  socket.on('host:deleteRoom', (_payload, cb) => {
    const info = requireHost(socket, cb);
    if (!info) return;
    const result = destroyRoom(info.roomId, 'host');
    if (!result.ok) {
      return typeof cb === 'function' && cb(result);
    }
    if (typeof cb === 'function') cb({ ok: true });
  });

  socket.on('disconnect', () => {
    const info = socketMeta.get(socket.id);
    const prevRoomId = info?.roomId || null;
    socketMeta.delete(socket.id);
    if (prevRoomId && manager.getRoom(prevRoomId)) {
      touchRoom(prevRoomId);
      syncRoomHostConnected(prevRoomId);
      broadcastRoomState(prevRoomId);
    }
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log('\n========================================');
  console.log('  Office YouTube Jukebox (Multi-Room)');
  console.log('========================================');
  console.log(`  Lobby        : http://localhost:${PORT}`);
  console.log(`  Max Rooms    : ${manager.maxRooms}`);
  console.log(`  Active Rooms : ${manager.rooms.size}`);
  console.log(`  Owner Panel  : ${ADMIN_PIN ? `http://localhost:${PORT}/admin` : 'disabled (set ADMIN_PIN)'}`);
  console.log(`  Idle Delete  : ${ROOM_IDLE_MINUTES > 0 ? `${ROOM_IDLE_MINUTES} min (protected: ${Array.from(PROTECTED_ROOMS).join(', ') || '-'})` : 'disabled'}`);
  const lanUrls = getLanUrls();
  lanUrls.forEach((u) => console.log(`  LAN URL      : ${u}`));
  console.log('========================================\n');
});

// --- Auto-delete idle rooms ---
if (ROOM_IDLE_MINUTES > 0) {
  const idleMs = ROOM_IDLE_MINUTES * 60 * 1000;
  const checkEveryMs = Math.min(60 * 1000, Math.max(5 * 1000, Math.floor(idleMs / 4)));

  setInterval(() => {
    const now = Date.now();
    for (const room of Array.from(manager.rooms.values())) {
      const expiresAt = getIdleExpiresAt(room);
      if (expiresAt !== null && expiresAt <= now) {
        const result = destroyRoom(room.id, 'idle');
        if (result.ok) {
          console.log(`[Idle] Room "${room.name}" (${room.id}) auto-deleted after ${ROOM_IDLE_MINUTES} min idle`);
        }
      }
    }
  }, checkEveryMs).unref();
}

// Housekeeping for stale brute-force entries
setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of authFailures.entries()) {
    if (now - entry.firstAt > AUTH_WINDOW_MS && (!entry.lockedUntil || entry.lockedUntil < now)) {
      authFailures.delete(key);
    }
  }
}, 10 * 60 * 1000).unref();
