(() => {
  const STORAGE_CLIENT_ID = 'ytq_client_id';
  const STORAGE_USER_NAME = 'ytq_user_name';

  const pathMatch = window.location.pathname.match(/^\/r\/([^/]+)/);
  const roomId = pathMatch ? decodeURIComponent(pathMatch[1]) : 'utama';
  const STORAGE_ROOM_CODE = `ytq_room_code_${roomId}`;

  const urlParams = new URLSearchParams(window.location.search);
  const queryCode = (urlParams.get('code') || '').trim();
  let roomPasscode = queryCode || (localStorage.getItem(STORAGE_ROOM_CODE) || '').trim();
  let joinedRoom = false;

  function getOrCreateClientId() {
    let id = localStorage.getItem(STORAGE_CLIENT_ID);
    if (!id) {
      id = crypto.randomUUID
        ? crypto.randomUUID()
        : `c_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
      localStorage.setItem(STORAGE_CLIENT_ID, id);
    }
    return id;
  }

  const clientId = getOrCreateClientId();
  let userName = (localStorage.getItem(STORAGE_USER_NAME) || '').trim();
  let state = null;
  let localProgressTimer = null;
  let musicOnly = true;
  let lastSearchResults = [];
  let lastSearchQuery = '';

  const ICONS = {
    music: '<svg class="icon icon-lg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>',
    clock: '<svg class="icon icon-lg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>',
    skip: '<svg class="icon icon-sm" viewBox="0 0 24 24" fill="currentColor"><path d="M5 4l10 8-10 8V4zm12 0h2v16h-2V4z"/></svg>',
    up: '<svg class="icon icon-sm" viewBox="0 0 24 24" fill="currentColor"><path d="M12 4l-8 9h5v7h6v-7h5z"/></svg>',
    plus: '<svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>',
    check: '<svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>',
    play: '<svg class="icon icon-sm" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>',
  };

  // DOM refs
  const roomNameHeader = document.getElementById('room-name-header');
  const hostLinkBtn = document.getElementById('host-link-btn');
  const shareRoomBtn = document.getElementById('share-room-btn');
  const connDot = document.getElementById('conn-dot');
  const onlineCountEl = document.getElementById('online-count');
  const namePill = document.getElementById('name-pill');
  const userNameLabel = document.getElementById('user-name-label');
  const addForm = document.getElementById('add-form');
  const urlInput = document.getElementById('yt-url-input');
  const pasteBtn = document.getElementById('paste-btn');
  const addSubmitBtn = document.getElementById('add-submit-btn');
  const addFeedback = document.getElementById('add-feedback');
  const filterMusicBtn = document.getElementById('filter-music');
  const filterAllBtn = document.getElementById('filter-all');
  const searchResultsWrap = document.getElementById('search-results-wrap');
  const searchResultsTitle = document.getElementById('search-results-title');
  const searchResultsList = document.getElementById('search-results-list');
  const closeSearchBtn = document.getElementById('close-search-btn');
  const npBackdrop = document.getElementById('np-backdrop');
  const nowPlayingEl = document.getElementById('now-playing-content');
  const eqIndicator = document.getElementById('eq-indicator');
  const hostDot = document.getElementById('host-dot');
  const hostStatusText = document.getElementById('host-status-text');
  const hostOfflineBanner = document.getElementById('host-offline-banner');
  const tabQueueBtn = document.getElementById('tab-queue');
  const tabHistoryBtn = document.getElementById('tab-history');
  const queueCountEl = document.getElementById('queue-count');
  const historyCountEl = document.getElementById('history-count');
  const queueSortNote = document.getElementById('queue-sort-note');
  const sortModeLabel = document.getElementById('sort-mode-label');
  const queuePanel = document.getElementById('queue-panel');
  const historyPanel = document.getElementById('history-panel');
  const passcodeModal = document.getElementById('passcode-modal');
  const passcodeModalTitle = document.getElementById('passcode-modal-title');
  const passcodeForm = document.getElementById('passcode-form');
  const passcodeInput = document.getElementById('passcode-input');
  const passcodeError = document.getElementById('passcode-error');
  const passcodeSubmitBtn = document.getElementById('passcode-submit-btn');
  const nameModal = document.getElementById('name-modal');
  const nameForm = document.getElementById('name-form');
  const nameInput = document.getElementById('name-input');
  const nameCancelBtn = document.getElementById('name-cancel-btn');
  const toastContainer = document.getElementById('toast-container');

  if (hostLinkBtn) {
    hostLinkBtn.href = `/host/${encodeURIComponent(roomId)}`;
  }

  const socket = io({
    reconnection: true,
    reconnectionDelay: 1000,
  });

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatTime(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const hrs = Math.floor(s / 3600);
    const mins = Math.floor((s % 3600) / 60);
    const rem = s % 60;
    if (hrs > 0) {
      return `${hrs}:${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
    }
    return `${mins}:${String(rem).padStart(2, '0')}`;
  }

  function formatRelativeTime(ts) {
    const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diffSec < 60) return 'baru saja';
    const mins = Math.floor(diffSec / 60);
    if (mins < 60) return `${mins} menit lalu`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `${hrs} jam lalu`;
    return `${Math.floor(hrs / 24)} hari lalu`;
  }

  function showToast(message, type = 'info') {
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = message;
    toastContainer.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transition = 'opacity 0.25s';
      setTimeout(() => el.remove(), 260);
    }, 3400);
  }

  function setFeedback(text, type = '') {
    addFeedback.textContent = text;
    addFeedback.className = `form-hint ${type}`.trim();
  }

  function updateNameDisplay() {
    userNameLabel.textContent = userName || 'Isi Nama';
  }

  function openNameModal(allowCancel = true) {
    nameInput.value = userName;
    nameCancelBtn.classList.toggle('hidden', !allowCancel);
    nameModal.classList.remove('hidden');
    setTimeout(() => nameInput.focus(), 40);
  }

  function closeNameModal() {
    nameModal.classList.add('hidden');
  }

  // Share room link button
  shareRoomBtn.addEventListener('click', async () => {
    const shareUrl = roomPasscode
      ? `${window.location.origin}/r/${encodeURIComponent(roomId)}?code=${encodeURIComponent(roomPasscode)}`
      : `${window.location.origin}/r/${encodeURIComponent(roomId)}`;
    try {
      await navigator.clipboard.writeText(shareUrl);
      showToast('Link ruangan disalin! Kirim ke rekan ruangan kamu.', 'success');
    } catch {
      window.prompt('Salin link ruangan ini:', shareUrl);
    }
  });

  function joinRoom(passcodeAttempt = roomPasscode, fromUser = false) {
    if (passcodeSubmitBtn) passcodeSubmitBtn.disabled = true;
    socket.emit(
      'room:join',
      {
        roomId,
        passcode: passcodeAttempt,
        clientId,
        name: userName || 'Tamu',
      },
      (res) => {
        if (passcodeSubmitBtn) passcodeSubmitBtn.disabled = false;

        if (res?.notFound) {
          joinedRoom = false;
          showToast('Ruangan tidak ditemukan. Kembali ke daftar ruangan...', 'error');
          setTimeout(() => {
            window.location.href = '/';
          }, 1400);
          return;
        }

        if (res?.requirePasscode) {
          joinedRoom = false;
          localStorage.removeItem(STORAGE_ROOM_CODE);
          if (res.roomName) {
            passcodeModalTitle.textContent = `Passcode — ${res.roomName}`;
            roomNameHeader.textContent = res.roomName;
          }
          passcodeError.textContent = fromUser ? res.error || 'Passcode salah.' : '';
          passcodeModal.classList.remove('hidden');
          setTimeout(() => passcodeInput.focus(), 40);
          return;
        }

        if (!res?.ok) {
          showToast(res?.error || 'Gagal masuk ke ruangan.', 'error');
          return;
        }

        joinedRoom = true;
        roomPasscode = passcodeAttempt;
        if (roomPasscode) {
          localStorage.setItem(STORAGE_ROOM_CODE, roomPasscode);
        }
        passcodeModal.classList.add('hidden');
        if (res.room?.name) {
          roomNameHeader.textContent = res.room.name;
          document.title = `${res.room.name} — Lagu`;
        }

        if (!userName) {
          openNameModal(false);
        }
      }
    );
  }

  function registerClient() {
    if (joinedRoom) {
      socket.emit('client:updateName', { name: userName || 'Tamu' });
    } else {
      joinRoom(roomPasscode, false);
    }
  }

  passcodeForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const attempt = passcodeInput.value.trim();
    if (!attempt) return;
    passcodeError.textContent = '';
    joinRoom(attempt, true);
  });

  // --- Rendering ---

  function renderPlaybackBar() {
    if (!state || !state.currentTrack) return;
    const pb = state.playback || {};
    const fill = document.getElementById('np-progress-fill');
    const elapsedEl = document.getElementById('np-elapsed');
    const durationEl = document.getElementById('np-duration');
    const statusTextEl = document.getElementById('np-state-text');

    let current = Number(pb.currentTime) || 0;
    const duration = Number(pb.duration) || 0;
    if (pb.isPlaying && pb.updatedAt) {
      current += (Date.now() - pb.updatedAt) / 1000;
      if (duration > 0) current = Math.min(current, duration);
    }

    const pct = duration > 0 ? Math.min(100, (current / duration) * 100) : 0;
    if (fill) fill.style.width = `${pct}%`;
    if (elapsedEl) elapsedEl.textContent = formatTime(current);
    if (durationEl) durationEl.textContent = duration > 0 ? formatTime(duration) : '--:--';
    if (statusTextEl) {
      statusTextEl.textContent = pb.hostConnected
        ? pb.isPlaying
          ? 'Memutar di speaker ruangan'
          : 'Dijeda oleh Host'
        : 'Menunggu Player Host';
    }
    eqIndicator.classList.toggle('paused', !(pb.hostConnected && pb.isPlaying));
  }

  function renderNowPlaying() {
    const track = state?.currentTrack;
    const pb = state?.playback || {};
    const threshold = state?.meta?.skipThreshold || 3;

    hostDot.className = `dot ${pb.hostConnected ? 'online' : 'offline'}`;
    hostStatusText.textContent = pb.hostConnected ? 'Player Aktif' : 'Player Offline';
    hostOfflineBanner.classList.toggle('hidden', Boolean(pb.hostConnected));

    if (!track) {
      eqIndicator.classList.add('paused');
      npBackdrop.style.backgroundImage = 'none';
      nowPlayingEl.innerHTML = `
        <div class="empty-state" style="padding:20px 10px;">
          <div class="empty-state-icon">${ICONS.music}</div>
          <div>Belum ada lagu diputar. Cari musik atau paste link YouTube di atas!</div>
        </div>`;
      return;
    }

    npBackdrop.style.backgroundImage = `url("${track.thumbnail.replace(/"/g, '')}")`;

    const skipVotes = Array.isArray(track.skipVotes) ? track.skipVotes : [];
    const hasVotedSkip = skipVotes.includes(clientId);

    nowPlayingEl.innerHTML = `
      <div class="now-playing">
        <a class="np-thumb-wrap" href="${escapeHtml(track.url)}" target="_blank" rel="noopener noreferrer">
          <img src="${escapeHtml(track.thumbnail)}" alt="${escapeHtml(track.title)}" />
        </a>
        <div class="np-info">
          <h3 class="np-title">${escapeHtml(track.title)}</h3>
          <div class="np-meta">
            <span>${escapeHtml(track.author)}</span>
            <span class="requester-badge">Request: ${escapeHtml(track.requestedBy)}</span>
          </div>
          <div class="progress-wrap">
            <div class="progress-bar">
              <div id="np-progress-fill" class="progress-fill"></div>
            </div>
            <div class="progress-times">
              <span id="np-elapsed">0:00</span>
              <span id="np-state-text"></span>
              <span id="np-duration">--:--</span>
            </div>
          </div>
        </div>
      </div>

      <div class="np-actions">
        <span style="font-size:12.5px;color:var(--text-muted);">
          Kurang cocok? Vote skip butuh <strong>${threshold}</strong> suara.
        </span>
        <button id="vote-skip-btn" class="btn btn-amber btn-sm ${hasVotedSkip ? 'active' : ''}" type="button">
          ${ICONS.skip}
          ${hasVotedSkip ? 'Batal Vote Skip' : 'Vote Skip'} (${skipVotes.length}/${threshold})
        </button>
      </div>
    `;

    const voteBtn = document.getElementById('vote-skip-btn');
    if (voteBtn) {
      voteBtn.addEventListener('click', () => {
        socket.emit('track:voteSkip', { clientId }, (res) => {
          if (!res?.ok) {
            showToast(res?.error || 'Gagal vote skip', 'error');
          } else if (!res.triggered) {
            showToast(res.voted ? 'Vote skip tercatat' : 'Vote skip dibatalkan', 'info');
          }
        });
      });
    }

    renderPlaybackBar();
  }

  function renderQueue() {
    const queue = state?.queue || [];
    queueCountEl.textContent = queue.length;

    const sortByVotes = state?.settings?.sortByVotes !== false;
    sortModeLabel.textContent = sortByVotes
      ? 'Urutan otomatis berdasarkan Upvote terbanyak'
      : 'Urutan sesuai waktu masuk (FIFO)';

    if (queue.length === 0) {
      queuePanel.innerHTML = `
        <div class="empty-state">
          <div class="empty-state-icon">${ICONS.music}</div>
          <div>Antrian masih kosong. Cari lagu atau paste link YouTube di atas!</div>
        </div>`;
      return;
    }

    queuePanel.innerHTML = queue
      .map((item, idx) => {
        const upvotes = Array.isArray(item.upvotes) ? item.upvotes : [];
        const voted = upvotes.includes(clientId);
        return `
          <div class="track-item">
            <div class="track-rank">#${idx + 1}</div>
            <img class="track-thumb" src="${escapeHtml(item.thumbnail)}" alt="" loading="lazy" />
            <div class="track-body">
              <div class="track-title">${escapeHtml(item.title)}</div>
              <div class="track-sub">
                <span>${escapeHtml(item.author)}</span>
                <span class="requester-badge">${escapeHtml(item.requestedBy)}</span>
                ${item.pinnedTop ? '<span class="pinned-badge">Prioritas Host</span>' : ''}
              </div>
            </div>
            <div class="track-actions">
              <button
                class="upvote-btn ${voted ? 'voted' : ''}"
                data-action="upvote"
                data-id="${escapeHtml(item.id)}"
                type="button"
                title="${voted ? 'Batalkan upvote' : 'Upvote lagu ini'}"
              >
                ${ICONS.up}
                <span>${upvotes.length}</span>
              </button>
            </div>
          </div>`;
      })
      .join('');
  }

  function renderHistory() {
    const history = state?.history || [];
    historyCountEl.textContent = history.length;

    if (history.length === 0) {
      historyPanel.innerHTML = `
        <div class="empty-state">
          <div class="empty-state-icon">${ICONS.clock}</div>
          <div>Belum ada riwayat lagu yang selesai diputar.</div>
        </div>`;
      return;
    }

    historyPanel.innerHTML = history
      .map(
        (item) => `
          <div class="track-item">
            <img class="track-thumb" src="${escapeHtml(item.thumbnail)}" alt="" loading="lazy" />
            <div class="track-body">
              <div class="track-title">${escapeHtml(item.title)}</div>
              <div class="track-sub">
                <span>${escapeHtml(item.author)}</span>
                <span class="requester-badge">${escapeHtml(item.requestedBy)}</span>
                <span>&middot; ${formatRelativeTime(item.playedAt)}</span>
              </div>
            </div>
            <div class="track-actions">
              <button
                class="btn btn-secondary btn-sm"
                data-action="requeue"
                data-vid="${escapeHtml(item.videoId)}"
                data-title="${escapeHtml(item.title)}"
                data-author="${escapeHtml(item.author)}"
                data-thumb="${escapeHtml(item.thumbnail)}"
                type="button"
              >
                ${ICONS.plus} Antrikan
              </button>
            </div>
          </div>`
      )
      .join('');
  }

  function looksLikeYouTubeUrl(text) {
    return /(?:https?:\/\/)?(?:www\.|m\.|music\.)?(?:youtube\.com\/|youtu\.be\/)/i.test(text || '');
  }

  function updateSubmitLabel() {
    const val = urlInput.value.trim();
    addSubmitBtn.textContent = looksLikeYouTubeUrl(val) ? 'Tambah Lagu' : 'Cari Lagu';
  }

  function getTrackStatus(videoId) {
    if (!state) return null;
    if (state.currentTrack?.videoId === videoId) return 'playing';
    if ((state.queue || []).some((item) => item.videoId === videoId)) return 'queued';
    return null;
  }

  function renderSearchResults() {
    if (!lastSearchResults || lastSearchResults.length === 0) {
      if (lastSearchQuery) {
        searchResultsWrap.classList.remove('hidden');
        searchResultsTitle.textContent = `Tidak ada hasil untuk "${lastSearchQuery}"`;
        searchResultsList.innerHTML = `
          <div class="empty-state" style="padding:18px 10px;">
            Coba kata kunci lain atau ubah filter ke <strong>Semua Video</strong>.
          </div>`;
      }
      return;
    }

    searchResultsWrap.classList.remove('hidden');
    searchResultsList.innerHTML = lastSearchResults
      .map((item) => {
        const status = getTrackStatus(item.videoId);
        let actionHtml = `
          <button
            class="btn btn-primary btn-sm"
            data-action="add-search"
            data-vid="${escapeHtml(item.videoId)}"
            type="button"
          >
            ${ICONS.plus} Antrikan
          </button>`;
        if (status === 'playing') {
          actionHtml = `<span class="status-tag playing">${ICONS.play} Diputar</span>`;
        } else if (status === 'queued') {
          actionHtml = `<span class="status-tag">${ICONS.check} Di Antrian</span>`;
        }

        return `
          <div class="track-item">
            <div class="thumb-box">
              <img class="track-thumb" src="${escapeHtml(item.thumbnail)}" alt="" loading="lazy" />
              ${item.duration ? `<span class="duration-badge">${escapeHtml(item.duration)}</span>` : ''}
            </div>
            <div class="track-body">
              <div class="track-title">${escapeHtml(item.title)}</div>
              <div class="track-sub"><span>${escapeHtml(item.author)}</span></div>
            </div>
            <div class="track-actions">${actionHtml}</div>
          </div>`;
      })
      .join('');
  }

  async function performSearch(query) {
    if (query.length < 2) {
      setFeedback('Ketik minimal 2 karakter untuk mencari lagu.', 'error');
      return;
    }

    addSubmitBtn.disabled = true;
    addSubmitBtn.textContent = 'Mencari...';
    setFeedback(`Mencari "${query}" di YouTube...`, '');

    try {
      const res = await fetch(
        `/api/search?q=${encodeURIComponent(query)}&music=${musicOnly ? '1' : '0'}&roomId=${encodeURIComponent(roomId)}`
      );
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setFeedback(data.error || 'Gagal mencari lagu.', 'error');
        return;
      }

      lastSearchQuery = query;
      lastSearchResults = data.results || [];
      const modeText = musicOnly ? 'Musik' : 'Semua Video';
      searchResultsTitle.textContent = `Hasil ${modeText} untuk "${query}" (${lastSearchResults.length})`;
      setFeedback('', '');
      renderSearchResults();
    } catch {
      setFeedback('Koneksi bermasalah saat mencari lagu.', 'error');
    } finally {
      addSubmitBtn.disabled = false;
      updateSubmitLabel();
    }
  }

  function renderAll() {
    if (!state) return;
    if (state.room?.name) {
      roomNameHeader.textContent = state.room.name;
      document.title = `${state.room.name} — Lagu`;
    }
    const online = state.meta?.activeListeners ?? 0;
    onlineCountEl.textContent = `${online} online`;
    renderNowPlaying();
    renderQueue();
    renderHistory();
    if (!searchResultsWrap.classList.contains('hidden')) {
      renderSearchResults();
    }
  }

  // --- Events ---

  socket.on('connect', () => {
    connDot.className = 'dot online';
    joinRoom(roomPasscode, false);
  });

  socket.on('disconnect', () => {
    connDot.className = 'dot offline';
    joinedRoom = false;
  });

  socket.on('room:deleted', (payload) => {
    const who =
      payload?.reason === 'idle'
        ? 'otomatis karena tidak aktif'
        : payload?.reason === 'admin'
          ? 'oleh Owner'
          : 'oleh Host';
    showToast(`Ruangan "${payload?.name || roomId}" telah dihapus ${who}.`, 'warning');
    setTimeout(() => {
      window.location.href = '/';
    }, 1500);
  });

  socket.on('state:update', (newState) => {
    state = newState;
    renderAll();
  });

  socket.on('playback:update', (playback) => {
    if (!state) return;
    state.playback = playback;
    renderPlaybackBar();
  });

  socket.on('toast', (payload) => {
    if (payload?.message) {
      showToast(payload.message, payload.type || 'info');
    }
  });

  function switchTab(tab) {
    const isQueue = tab === 'queue';
    tabQueueBtn.classList.toggle('active', isQueue);
    tabQueueBtn.setAttribute('aria-selected', String(isQueue));
    tabHistoryBtn.classList.toggle('active', !isQueue);
    tabHistoryBtn.setAttribute('aria-selected', String(!isQueue));
    queuePanel.classList.toggle('hidden', !isQueue);
    queueSortNote.classList.toggle('hidden', !isQueue);
    historyPanel.classList.toggle('hidden', isQueue);
  }

  tabQueueBtn.addEventListener('click', () => switchTab('queue'));
  tabHistoryBtn.addEventListener('click', () => switchTab('history'));

  namePill.addEventListener('click', () => openNameModal(true));
  nameCancelBtn.addEventListener('click', closeNameModal);
  nameModal.addEventListener('click', (e) => {
    if (e.target === nameModal && userName) closeNameModal();
  });

  nameForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const cleaned = nameInput.value.trim().slice(0, 32);
    if (!cleaned) return;
    userName = cleaned;
    localStorage.setItem(STORAGE_USER_NAME, userName);
    updateNameDisplay();
    registerClient();
    closeNameModal();
    showToast(`Halo, ${userName}!`, 'success');
  });

  urlInput.addEventListener('input', updateSubmitLabel);

  filterMusicBtn.addEventListener('click', () => {
    musicOnly = true;
    filterMusicBtn.classList.add('active');
    filterAllBtn.classList.remove('active');
    if (lastSearchQuery && !searchResultsWrap.classList.contains('hidden')) {
      performSearch(lastSearchQuery);
    }
  });

  filterAllBtn.addEventListener('click', () => {
    musicOnly = false;
    filterAllBtn.classList.add('active');
    filterMusicBtn.classList.remove('active');
    if (lastSearchQuery && !searchResultsWrap.classList.contains('hidden')) {
      performSearch(lastSearchQuery);
    }
  });

  closeSearchBtn.addEventListener('click', () => {
    searchResultsWrap.classList.add('hidden');
    lastSearchResults = [];
    lastSearchQuery = '';
  });

  pasteBtn.addEventListener('click', async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        urlInput.value = text.trim();
        urlInput.focus();
        updateSubmitLabel();
        setFeedback(
          looksLikeYouTubeUrl(urlInput.value)
            ? 'Link berhasil di-paste. Klik Tambah Lagu!'
            : 'Teks di-paste. Klik Cari Lagu!',
          ''
        );
      }
    } catch {
      urlInput.focus();
      setFeedback('Tekan Ctrl+V / Cmd+V di kolom input untuk paste.', '');
    }
  });

  addForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const rawInput = urlInput.value.trim();
    if (!rawInput) return;

    if (!looksLikeYouTubeUrl(rawInput)) {
      performSearch(rawInput);
      return;
    }

    if (!userName) {
      openNameModal(false);
      showToast('Isi nama kamu dulu ya sebelum request lagu!', 'warning');
      return;
    }

    addSubmitBtn.disabled = true;
    addSubmitBtn.textContent = 'Menambah...';
    setFeedback('Mengambil judul & thumbnail dari YouTube...', '');

    socket.emit(
      'queue:add',
      {
        url: rawInput,
        requestedBy: userName,
        clientId,
      },
      (res) => {
        addSubmitBtn.disabled = false;
        updateSubmitLabel();

        if (!res?.ok) {
          setFeedback(res?.error || 'Gagal menambahkan lagu.', 'error');
          return;
        }

        urlInput.value = '';
        updateSubmitLabel();
        setFeedback(
          res.startedImmediately
            ? `Langsung diputar: ${res.item.title}`
            : `Masuk antrian: ${res.item.title}`,
          'success'
        );
      }
    );
  });

  searchResultsList.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-action="add-search"]');
    if (!btn) return;
    if (!userName) {
      openNameModal(false);
      showToast('Isi nama kamu dulu ya sebelum request lagu!', 'warning');
      return;
    }

    const picked = lastSearchResults.find((r) => r.videoId === btn.dataset.vid);
    if (!picked) return;

    btn.disabled = true;
    btn.textContent = 'Menambah...';

    socket.emit(
      'queue:add',
      {
        url: picked.url,
        requestedBy: userName,
        clientId,
        metadata: {
          title: picked.title,
          author: picked.author,
          thumbnail: picked.thumbnail,
        },
      },
      (res) => {
        if (!res?.ok) {
          btn.disabled = false;
          btn.innerHTML = `${ICONS.plus} Antrikan`;
          showToast(res?.error || 'Gagal menambahkan lagu', 'error');
          return;
        }
        renderSearchResults();
      }
    );
  });

  queuePanel.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-action="upvote"]');
    if (!btn) return;
    socket.emit('queue:upvote', { itemId: btn.dataset.id, clientId }, (res) => {
      if (!res?.ok) {
        showToast(res?.error || 'Gagal upvote', 'error');
      }
    });
  });

  historyPanel.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-action="requeue"]');
    if (!btn) return;
    if (!userName) {
      openNameModal(false);
      return;
    }

    btn.disabled = true;
    socket.emit(
      'queue:requeue',
      {
        videoId: btn.dataset.vid,
        title: btn.dataset.title,
        author: btn.dataset.author,
        thumbnail: btn.dataset.thumb,
        requestedBy: userName,
        clientId,
      },
      (res) => {
        btn.disabled = false;
        if (!res?.ok) {
          showToast(res?.error || 'Gagal mengantrikan ulang', 'error');
        } else {
          switchTab('queue');
        }
      }
    );
  });

  localProgressTimer = setInterval(renderPlaybackBar, 1000);
  window.addEventListener('beforeunload', () => clearInterval(localProgressTimer));

  updateNameDisplay();
})();
