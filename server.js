require('dotenv').config();

const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const { Server } = require('socket.io');
const QRCode = require('qrcode');

const { extractVideoId, fetchVideoMetadata, searchYouTube } = require('./lib/youtube');
const { RoomManager } = require('./lib/store');

const PORT = Number(process.env.PORT) || 3000;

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

function leaveCurrentRoom(socket) {
  const info = socketMeta.get(socket.id);
  if (!info || !info.roomId) return;
  const prevRoomId = info.roomId;
  socket.leave(`room:${prevRoomId}`);
  info.roomId = null;
  info.isHost = false;
  syncRoomHostConnected(prevRoomId);
  broadcastRoomState(prevRoomId);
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
    if (!manager.verifyHostPin(room, payload.pin)) {
      return reply({ ok: false, error: 'PIN Host salah untuk ruangan ini.' });
    }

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
    return reply({ ok: true, room: { id: room.id, name: room.name, passcode: room.passcode } });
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
    const roomId = info.roomId;
    const result = manager.deleteRoom(roomId);
    if (!result.ok) {
      return typeof cb === 'function' && cb(result);
    }

    io.to(`room:${roomId}`).emit('room:deleted', {
      roomId,
      name: result.deleted.name,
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
    if (typeof cb === 'function') cb({ ok: true });
  });

  socket.on('disconnect', () => {
    const info = socketMeta.get(socket.id);
    const prevRoomId = info?.roomId || null;
    socketMeta.delete(socket.id);
    if (prevRoomId && manager.getRoom(prevRoomId)) {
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
  const lanUrls = getLanUrls();
  lanUrls.forEach((u) => console.log(`  LAN URL      : ${u}`));
  console.log('========================================\n');
});
