const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(__dirname, '..', 'data');
const ROOMS_FILE = path.join(DATA_DIR, 'rooms.json');
const LEGACY_STATE_FILE = path.join(DATA_DIR, 'state.json');
const MAX_HISTORY = 100;
const MAX_ROOMS = Math.max(1, Number(process.env.MAX_ROOMS) || 10);

function generateCode(len = 6) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  const bytes = crypto.randomBytes(len);
  for (let i = 0; i < len; i++) {
    out += chars[bytes[i] % chars.length];
  }
  return out;
}

function slugifyRoomId(name) {
  const base = String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
  return base || `room-${generateCode(4).toLowerCase()}`;
}

function createRoomRecord({ id, name, hostPin, passcode, legacy }) {
  const now = Date.now();
  return {
    id,
    name: String(name || 'Ruang Musik').trim().slice(0, 40) || 'Ruang Musik',
    hostPin: String(hostPin || process.env.HOST_PIN || '1234').trim().slice(0, 24) || '1234',
    passcode: String(passcode ?? '').trim().toUpperCase().slice(0, 24),
    createdAt: now,
    lastActivityAt: now,
    currentTrack: legacy?.currentTrack || null,
    queue: Array.isArray(legacy?.queue) ? legacy.queue : [],
    history: Array.isArray(legacy?.history) ? legacy.history.slice(0, MAX_HISTORY) : [],
    playback: {
      isPlaying: false,
      currentTime: 0,
      duration: 0,
      hostConnected: false,
      updatedAt: 0,
    },
    settings: {
      sortByVotes: legacy?.settings?.sortByVotes ?? true,
      skipVoteMode: legacy?.settings?.skipVoteMode === 'auto' ? 'auto' : 'fixed',
      skipVoteThreshold: Number(legacy?.settings?.skipVoteThreshold) || 3,
      publicUrl: process.env.PUBLIC_URL || legacy?.settings?.publicUrl || '',
    },
  };
}

class RoomManager {
  constructor() {
    this.maxRooms = MAX_ROOMS;
    this.rooms = new Map();
    this.load();
  }

  load() {
    try {
      if (fs.existsSync(ROOMS_FILE)) {
        const raw = fs.readFileSync(ROOMS_FILE, 'utf8');
        const parsed = JSON.parse(raw);
        const list = Array.isArray(parsed.rooms) ? parsed.rooms : [];
        for (const r of list.slice(0, this.maxRooms)) {
          if (!r?.id) continue;
          const hydrated = createRoomRecord({
            id: r.id,
            name: r.name,
            hostPin: r.hostPin,
            passcode: r.passcode,
            legacy: r,
          });
          hydrated.createdAt = r.createdAt || hydrated.createdAt;
          hydrated.lastActivityAt = r.lastActivityAt || hydrated.lastActivityAt;
          this.sortQueue(hydrated);
          this.rooms.set(hydrated.id, hydrated);
        }
      } else if (fs.existsSync(LEGACY_STATE_FILE)) {
        // One-time migration from single-room state.json
        const raw = fs.readFileSync(LEGACY_STATE_FILE, 'utf8');
        const legacy = JSON.parse(raw);
        const migrated = createRoomRecord({
          id: 'utama',
          name: 'Ruang Utama',
          hostPin: process.env.HOST_PIN || '1234',
          passcode: 'UTAMA',
          legacy,
        });
        this.sortQueue(migrated);
        this.rooms.set(migrated.id, migrated);
        this.save();
        console.log('[Store] Migrated legacy state.json into default room "utama" (passcode: UTAMA)');
      }
    } catch (err) {
      console.warn('[Store] Failed to load rooms state:', err.message);
    }

    // Ensure at least one default room exists on fresh install
    if (this.rooms.size === 0) {
      const initial = createRoomRecord({
        id: 'utama',
        name: 'Ruang Utama',
        hostPin: process.env.HOST_PIN || '1234',
        passcode: 'UTAMA',
      });
      this.rooms.set(initial.id, initial);
      this.save();
    }
  }

  save() {
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const serializable = Array.from(this.rooms.values()).map((r) => ({
        id: r.id,
        name: r.name,
        hostPin: r.hostPin,
        passcode: r.passcode,
        createdAt: r.createdAt,
        lastActivityAt: r.lastActivityAt,
        currentTrack: r.currentTrack,
        queue: r.queue,
        history: r.history,
        settings: r.settings,
      }));
      const tmpFile = `${ROOMS_FILE}.tmp`;
      fs.writeFileSync(tmpFile, JSON.stringify({ rooms: serializable }, null, 2), 'utf8');
      fs.renameSync(tmpFile, ROOMS_FILE);
    } catch (err) {
      console.error('[Store] Failed to persist rooms:', err.message);
    }
  }

  getRoom(roomId) {
    if (!roomId || typeof roomId !== 'string') return null;
    return this.rooms.get(roomId.trim().toLowerCase()) || null;
  }

  findByPasscode(passcode) {
    const target = String(passcode || '').trim().toUpperCase();
    if (!target) return null;
    for (const room of this.rooms.values()) {
      if (room.passcode && room.passcode.toUpperCase() === target) {
        return room;
      }
    }
    // Also allow entering roomId directly as a convenience
    return this.getRoom(target.toLowerCase());
  }

  isPasscodeTaken(passcode, excludeRoomId = null) {
    const normalized = String(passcode || '').trim().toUpperCase();
    if (!normalized) return false;
    for (const room of this.rooms.values()) {
      if (excludeRoomId && room.id === excludeRoomId) continue;
      if (room.passcode && room.passcode.toUpperCase() === normalized) {
        return true;
      }
    }
    return false;
  }

  verifyRoomPasscode(room, input) {
    if (!room) return false;
    if (!room.passcode) return true; // Room accessible via URL link without passcode
    const a = Buffer.from(String(input || '').trim().toUpperCase(), 'utf8');
    const b = Buffer.from(room.passcode.toUpperCase(), 'utf8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }

  verifyHostPin(room, input) {
    if (!room || typeof input !== 'string') return false;
    const a = Buffer.from(input.trim(), 'utf8');
    const b = Buffer.from(room.hostPin, 'utf8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }

  createRoom({ name, passcode, hostPin, usePasscode = true }) {
    if (this.rooms.size >= this.maxRooms) {
      return {
        ok: false,
        error: `Batas maksimal ${this.maxRooms} ruangan/host sudah tercapai. Hapus ruangan yang tidak terpakai terlebih dahulu.`,
      };
    }

    const cleanName = String(name || '').trim().slice(0, 40);
    if (cleanName.length < 2) {
      return { ok: false, error: 'Nama ruangan minimal 2 karakter.' };
    }

    const cleanHostPin = String(hostPin || '').trim().slice(0, 24);
    if (cleanHostPin.length < 4) {
      return { ok: false, error: 'PIN Host minimal 4 karakter.' };
    }

    let finalPasscode = '';
    if (usePasscode) {
      const provided = String(passcode || '').trim().toUpperCase().replace(/\s+/g, '').slice(0, 24);
      if (provided) {
        if (provided.length < 3) {
          return { ok: false, error: 'Passcode room minimal 3 karakter (atau nonaktifkan passcode untuk akses link langsung).' };
        }
        if (this.isPasscodeTaken(provided)) {
          return { ok: false, error: `Passcode "${provided}" sudah dipakai ruangan lain. Gunakan passcode lain.` };
        }
        finalPasscode = provided;
      } else {
        do {
          finalPasscode = generateCode(6);
        } while (this.isPasscodeTaken(finalPasscode));
      }
    }

    // Generate unique URL-friendly roomId
    let baseId = slugifyRoomId(cleanName);
    let roomId = baseId;
    let suffix = 2;
    while (this.rooms.has(roomId)) {
      roomId = `${baseId}-${suffix++}`;
    }

    const room = createRoomRecord({
      id: roomId,
      name: cleanName,
      hostPin: cleanHostPin,
      passcode: finalPasscode,
    });

    this.rooms.set(room.id, room);
    this.save();
    return { ok: true, room };
  }

  deleteRoom(roomId) {
    const room = this.getRoom(roomId);
    if (!room) return { ok: false, error: 'Ruangan tidak ditemukan.' };
    this.rooms.delete(room.id);
    this.save();
    return { ok: true, deleted: room };
  }

  updateRoomMeta(roomId, patch = {}) {
    const room = this.getRoom(roomId);
    if (!room) return { ok: false, error: 'Ruangan tidak ditemukan.' };

    if (typeof patch.name === 'string') {
      const cleanName = patch.name.trim().slice(0, 40);
      if (cleanName.length < 2) {
        return { ok: false, error: 'Nama ruangan minimal 2 karakter.' };
      }
      room.name = cleanName;
    }

    if (patch.passcode !== undefined) {
      const cleanCode = String(patch.passcode || '').trim().toUpperCase().replace(/\s+/g, '').slice(0, 24);
      if (cleanCode && cleanCode.length < 3) {
        return { ok: false, error: 'Passcode minimal 3 karakter, atau kosongkan untuk link langsung.' };
      }
      if (cleanCode && this.isPasscodeTaken(cleanCode, room.id)) {
        return { ok: false, error: `Passcode "${cleanCode}" sudah dipakai ruangan lain.` };
      }
      room.passcode = cleanCode;
    }

    if (typeof patch.hostPin === 'string' && patch.hostPin.trim()) {
      const cleanPin = patch.hostPin.trim().slice(0, 24);
      if (cleanPin.length < 4) {
        return { ok: false, error: 'PIN Host minimal 4 karakter.' };
      }
      room.hostPin = cleanPin;
    }

    room.lastActivityAt = Date.now();
    this.save();
    return { ok: true, room };
  }

  // --- Per-Room Queue & Playback Operations ---

  sortQueue(room) {
    if (!room.settings.sortByVotes) {
      room.queue.sort((a, b) => a.addedAt - b.addedAt);
      return;
    }
    room.queue.sort((a, b) => {
      if (a.pinnedTop && !b.pinnedTop) return -1;
      if (!a.pinnedTop && b.pinnedTop) return 1;
      const voteDiff = (b.upvotes?.length || 0) - (a.upvotes?.length || 0);
      if (voteDiff !== 0) return voteDiff;
      return a.addedAt - b.addedAt;
    });
  }

  getSkipThreshold(room, activeListeners) {
    if (room.settings.skipVoteMode === 'auto') {
      const count = Math.max(1, activeListeners || 1);
      return Math.max(2, Math.ceil(count / 2));
    }
    return Math.max(1, Number(room.settings.skipVoteThreshold) || 3);
  }

  isDuplicate(room, videoId) {
    if (room.currentTrack && room.currentTrack.videoId === videoId) {
      return { duplicate: true, where: 'playing' };
    }
    const existing = room.queue.find((item) => item.videoId === videoId);
    if (existing) {
      return { duplicate: true, where: 'queue', item: existing };
    }
    return { duplicate: false };
  }

  addTrack(roomId, { videoId, title, author, thumbnail, url, requestedBy, requesterId }) {
    const room = this.getRoom(roomId);
    if (!room) return { ok: false, reason: 'not_found' };

    const dup = this.isDuplicate(room, videoId);
    if (dup.duplicate) {
      return { ok: false, reason: 'duplicate', where: dup.where, existingItem: dup.item };
    }

    const now = Date.now();
    const cleanName = (requestedBy || 'Anonim').trim().slice(0, 32) || 'Anonim';

    const item = {
      id: crypto.randomUUID(),
      videoId,
      title,
      author,
      thumbnail,
      url,
      requestedBy: cleanName,
      requesterId: requesterId || '',
      addedAt: now,
      upvotes: [],
      skipVotes: [],
      pinnedTop: false,
    };

    room.lastActivityAt = now;

    if (!room.currentTrack) {
      item.startedAt = now;
      room.currentTrack = item;
      room.playback.currentTime = 0;
      room.playback.duration = 0;
      this.save();
      return { ok: true, startedImmediately: true, item };
    }

    room.queue.push(item);
    this.sortQueue(room);
    this.save();
    return { ok: true, startedImmediately: false, item };
  }

  advanceTrack(roomId, reason = 'ended') {
    const room = this.getRoom(roomId);
    if (!room) return { previous: null, current: null };

    const previous = room.currentTrack;
    if (previous) {
      room.history.unshift({
        id: crypto.randomUUID(),
        videoId: previous.videoId,
        title: previous.title,
        author: previous.author,
        thumbnail: previous.thumbnail,
        url: previous.url,
        requestedBy: previous.requestedBy,
        playedAt: Date.now(),
        finishReason: reason,
      });
      if (room.history.length > MAX_HISTORY) {
        room.history = room.history.slice(0, MAX_HISTORY);
      }
    }

    const next = room.queue.shift() || null;
    if (next) {
      next.startedAt = Date.now();
      next.skipVotes = [];
      next.pinnedTop = false;
    }

    room.currentTrack = next;
    room.playback.currentTime = 0;
    room.playback.duration = 0;
    room.playback.isPlaying = Boolean(next);
    room.lastActivityAt = Date.now();
    this.save();

    return { previous, current: next };
  }

  playQueuedNow(roomId, itemId) {
    const room = this.getRoom(roomId);
    if (!room) return { ok: false };

    const idx = room.queue.findIndex((item) => item.id === itemId);
    if (idx === -1) return { ok: false };

    const [selected] = room.queue.splice(idx, 1);
    const previous = room.currentTrack;
    if (previous) {
      room.history.unshift({
        id: crypto.randomUUID(),
        videoId: previous.videoId,
        title: previous.title,
        author: previous.author,
        thumbnail: previous.thumbnail,
        url: previous.url,
        requestedBy: previous.requestedBy,
        playedAt: Date.now(),
        finishReason: 'host-skip',
      });
      if (room.history.length > MAX_HISTORY) {
        room.history = room.history.slice(0, MAX_HISTORY);
      }
    }

    selected.startedAt = Date.now();
    selected.skipVotes = [];
    selected.pinnedTop = false;
    room.currentTrack = selected;
    room.playback.currentTime = 0;
    room.playback.duration = 0;
    room.playback.isPlaying = true;
    room.lastActivityAt = Date.now();
    this.save();

    return { ok: true, current: selected };
  }

  toggleUpvote(roomId, itemId, clientId) {
    const room = this.getRoom(roomId);
    if (!room || !clientId) return { ok: false };
    const item = room.queue.find((q) => q.id === itemId);
    if (!item) return { ok: false };

    const idx = item.upvotes.indexOf(clientId);
    let voted;
    if (idx >= 0) {
      item.upvotes.splice(idx, 1);
      voted = false;
    } else {
      item.upvotes.push(clientId);
      voted = true;
    }

    this.sortQueue(room);
    room.lastActivityAt = Date.now();
    this.save();
    return { ok: true, voted, count: item.upvotes.length, item };
  }

  toggleSkipVote(roomId, clientId, activeListeners) {
    const room = this.getRoom(roomId);
    if (!room || !clientId || !room.currentTrack) return { ok: false };

    const track = room.currentTrack;
    if (!Array.isArray(track.skipVotes)) track.skipVotes = [];

    const idx = track.skipVotes.indexOf(clientId);
    let voted;
    if (idx >= 0) {
      track.skipVotes.splice(idx, 1);
      voted = false;
    } else {
      track.skipVotes.push(clientId);
      voted = true;
    }

    const threshold = this.getSkipThreshold(room, activeListeners);
    const count = track.skipVotes.length;

    if (count >= threshold) {
      const skippedTitle = track.title;
      const result = this.advanceTrack(roomId, 'vote-skip');
      return {
        ok: true,
        voted,
        count,
        threshold,
        triggered: true,
        skippedTitle,
        nextTrack: result.current,
      };
    }

    this.save();
    return { ok: true, voted, count, threshold, triggered: false };
  }

  removeFromQueue(roomId, itemId) {
    const room = this.getRoom(roomId);
    if (!room) return { ok: false };
    const idx = room.queue.findIndex((q) => q.id === itemId);
    if (idx === -1) return { ok: false };
    const [removed] = room.queue.splice(idx, 1);
    room.lastActivityAt = Date.now();
    this.save();
    return { ok: true, removed };
  }

  moveToTop(roomId, itemId) {
    const room = this.getRoom(roomId);
    if (!room) return { ok: false };
    const idx = room.queue.findIndex((q) => q.id === itemId);
    if (idx === -1) return { ok: false };
    const [item] = room.queue.splice(idx, 1);
    for (const q of room.queue) q.pinnedTop = false;
    item.pinnedTop = true;
    room.queue.unshift(item);
    room.lastActivityAt = Date.now();
    this.save();
    return { ok: true, item };
  }

  clearQueue(roomId) {
    const room = this.getRoom(roomId);
    if (!room) return { ok: false };
    const count = room.queue.length;
    room.queue = [];
    this.save();
    return { ok: true, count };
  }

  clearHistory(roomId) {
    const room = this.getRoom(roomId);
    if (!room) return { ok: false };
    room.history = [];
    this.save();
    return { ok: true };
  }

  updatePlayback(roomId, patch) {
    const room = this.getRoom(roomId);
    if (!room) return;
    room.playback = {
      ...room.playback,
      ...patch,
      updatedAt: Date.now(),
    };
  }

  updateSettings(roomId, patch = {}) {
    const room = this.getRoom(roomId);
    if (!room) return null;

    const next = { ...room.settings };
    if (typeof patch.sortByVotes === 'boolean') {
      next.sortByVotes = patch.sortByVotes;
    }
    if (patch.skipVoteMode === 'fixed' || patch.skipVoteMode === 'auto') {
      next.skipVoteMode = patch.skipVoteMode;
    }
    if (patch.skipVoteThreshold !== undefined) {
      const num = Number(patch.skipVoteThreshold);
      if (Number.isFinite(num) && num >= 1 && num <= 50) {
        next.skipVoteThreshold = Math.round(num);
      }
    }
    if (typeof patch.publicUrl === 'string') {
      next.publicUrl = patch.publicUrl.trim().replace(/\/+$/, '');
    }

    room.settings = next;
    this.sortQueue(room);
    this.save();
    return room.settings;
  }

  getLobbySummary(getListenerCountFn) {
    const rooms = Array.from(this.rooms.values()).map((r) => ({
      id: r.id,
      name: r.name,
      hasPasscode: Boolean(r.passcode),
      hostConnected: Boolean(r.playback.hostConnected),
      isPlaying: Boolean(r.playback.isPlaying && r.currentTrack),
      currentTrack: r.currentTrack
        ? {
            title: r.currentTrack.title,
            author: r.currentTrack.author,
            thumbnail: r.currentTrack.thumbnail,
          }
        : null,
      queueLength: r.queue.length,
      activeListeners: typeof getListenerCountFn === 'function' ? getListenerCountFn(r.id) : 0,
      createdAt: r.createdAt,
    }));

    return {
      maxRooms: this.maxRooms,
      roomCount: rooms.length,
      rooms,
    };
  }

  getPublicRoomState(roomId, activeListeners = 0, includeHostSecrets = false) {
    const room = this.getRoom(roomId);
    if (!room) return null;

    return {
      room: {
        id: room.id,
        name: room.name,
        hasPasscode: Boolean(room.passcode),
        ...(includeHostSecrets ? { passcode: room.passcode } : {}),
      },
      currentTrack: room.currentTrack,
      queue: room.queue,
      history: room.history,
      playback: room.playback,
      settings: room.settings,
      meta: {
        activeListeners,
        skipThreshold: this.getSkipThreshold(room, activeListeners),
      },
    };
  }
}

module.exports = { RoomManager, MAX_ROOMS };
