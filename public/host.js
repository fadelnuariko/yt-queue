(() => {
  const pathMatch = window.location.pathname.match(/^\/host\/([^/]+)/);
  const roomId = pathMatch ? decodeURIComponent(pathMatch[1]) : 'utama';

  const STORAGE_PIN = `ytq_host_pin_${roomId}`;
  const STORAGE_VOLUME = `ytq_host_volume_${roomId}`;

  const socket = io({
    reconnection: true,
    reconnectionDelay: 1000,
  });

  let isAuthenticated = false;
  let state = null;
  let networkInfo = null;
  let hostMusicOnly = true;
  let hostSearchResults = [];
  let hostSearchQuery = '';

  // YouTube Player state
  let ytApiReady = false;
  let player = null;
  let playerReady = false;
  let userGestureUnlocked = false;
  let loadedTrackId = null;
  let syncInterval = null;
  let savedVolume = Number(localStorage.getItem(STORAGE_VOLUME));
  if (!Number.isFinite(savedVolume) || savedVolume < 0 || savedVolume > 100) {
    savedVolume = 80;
  }

  const ICONS = {
    play: '<svg class="icon icon-sm" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>',
    pause: '<svg class="icon icon-sm" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg>',
    up: '<svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/></svg>',
    trash: '<svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>',
    plus: '<svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>',
    check: '<svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>',
    music: '<svg class="icon icon-lg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>',
    clock: '<svg class="icon icon-lg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>',
    volHigh: '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>',
    volLow: '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>',
    volMute: '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>',
  };

  // DOM refs
  const hostRoomNameEl = document.getElementById('host-room-name');
  const hostRoomSubtitleEl = document.getElementById('host-room-subtitle');
  const remoteLinkBtn = document.getElementById('remote-link-btn');
  const connDot = document.getElementById('conn-dot');
  const onlineCountEl = document.getElementById('online-count');
  const logoutBtn = document.getElementById('logout-btn');
  const openQrBtn = document.getElementById('open-qr-btn');
  const idleQrBtn = document.getElementById('idle-qr-btn');
  const autoplayOverlay = document.getElementById('autoplay-overlay');
  const activateAudioBtn = document.getElementById('activate-audio-btn');
  const idleOverlay = document.getElementById('idle-overlay');
  const hostTrackTitle = document.getElementById('host-track-title');
  const hostTrackMeta = document.getElementById('host-track-meta');
  const hostSkipBadge = document.getElementById('host-skip-badge');
  const hostSkipCount = document.getElementById('host-skip-count');
  const btnPlayPause = document.getElementById('btn-play-pause');
  const btnReplay = document.getElementById('btn-replay');
  const btnSkip = document.getElementById('btn-skip');
  const btnMute = document.getElementById('btn-mute');
  const volumeSlider = document.getElementById('volume-slider');
  const volumeValue = document.getElementById('volume-value');

  // Settings tabs & refs
  const stabPlayback = document.getElementById('stab-playback');
  const stabRoom = document.getElementById('stab-room');
  const spanelPlayback = document.getElementById('spanel-playback');
  const spanelRoom = document.getElementById('spanel-room');
  const settingSortVotes = document.getElementById('setting-sort-votes');
  const settingSkipMode = document.getElementById('setting-skip-mode');
  const settingSkipThreshold = document.getElementById('setting-skip-threshold');
  const roomMetaForm = document.getElementById('room-meta-form');
  const settingRoomName = document.getElementById('setting-room-name');
  const settingRoomPasscode = document.getElementById('setting-room-passcode');
  const settingRoomPin = document.getElementById('setting-room-pin');
  const btnDeleteRoom = document.getElementById('btn-delete-room');
  const publicUrlForm = document.getElementById('public-url-form');
  const settingPublicUrl = document.getElementById('setting-public-url');

  // Queue / History / Search refs
  const hostAddForm = document.getElementById('host-add-form');
  const hostUrlInput = document.getElementById('host-url-input');
  const hostAddBtn = document.getElementById('host-add-btn');
  const hostAddFeedback = document.getElementById('host-add-feedback');
  const hostFilterMusic = document.getElementById('host-filter-music');
  const hostFilterAll = document.getElementById('host-filter-all');
  const hostSearchWrap = document.getElementById('host-search-wrap');
  const hostSearchTitle = document.getElementById('host-search-title');
  const hostSearchList = document.getElementById('host-search-list');
  const hostCloseSearch = document.getElementById('host-close-search');
  const tabQueueBtn = document.getElementById('host-tab-queue');
  const tabHistoryBtn = document.getElementById('host-tab-history');
  const queueCountEl = document.getElementById('host-queue-count');
  const historyCountEl = document.getElementById('host-history-count');
  const queueToolbar = document.getElementById('host-queue-toolbar');
  const historyToolbar = document.getElementById('host-history-toolbar');
  const queueList = document.getElementById('host-queue-list');
  const historyList = document.getElementById('host-history-list');
  const btnClearQueue = document.getElementById('btn-clear-queue');
  const btnClearHistory = document.getElementById('btn-clear-history');

  // Modals
  const pinModal = document.getElementById('pin-modal');
  const pinModalTitle = document.getElementById('pin-modal-title');
  const pinForm = document.getElementById('pin-form');
  const pinInput = document.getElementById('pin-input');
  const pinError = document.getElementById('pin-error');
  const pinSubmitBtn = document.getElementById('pin-submit-btn');

  const qrModal = document.getElementById('qr-modal');
  const qrModalTitle = document.getElementById('qr-modal-title');
  const qrPasscodeWrap = document.getElementById('qr-passcode-wrap');
  const qrPasscodeBadge = document.getElementById('qr-passcode-badge');
  const qrImage = document.getElementById('qr-image');
  const qrSourceLabel = document.getElementById('qr-source-label');
  const shareUrlInput = document.getElementById('share-url-input');
  const copyShareBtn = document.getElementById('copy-share-btn');
  const lanListBox = document.getElementById('lan-list-box');
  const closeQrBtn = document.getElementById('close-qr-btn');

  const toastContainer = document.getElementById('toast-container');

  if (remoteLinkBtn) {
    remoteLinkBtn.href = `/r/${encodeURIComponent(roomId)}`;
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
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

  function setPlayPauseButton(playing) {
    btnPlayPause.innerHTML = playing ? `${ICONS.pause}<span>Pause</span>` : `${ICONS.play}<span>Play</span>`;
  }

  // Settings tab switch
  stabPlayback.addEventListener('click', () => {
    stabPlayback.classList.add('active');
    stabRoom.classList.remove('active');
    spanelPlayback.classList.remove('hidden');
    spanelRoom.classList.add('hidden');
  });

  stabRoom.addEventListener('click', () => {
    stabRoom.classList.add('active');
    stabPlayback.classList.remove('active');
    spanelRoom.classList.remove('hidden');
    spanelPlayback.classList.add('hidden');
  });

  // --- Load YouTube IFrame API ---
  const ytScript = document.createElement('script');
  ytScript.src = 'https://www.youtube.com/iframe_api';
  document.head.appendChild(ytScript);

  window.onYouTubeIframeAPIReady = () => {
    ytApiReady = true;
    ensurePlayer();
  };

  function ensurePlayer() {
    if (!ytApiReady || !isAuthenticated || player) return;
    player = new YT.Player('yt-player', {
      width: '100%',
      height: '100%',
      playerVars: {
        autoplay: 1,
        controls: 1,
        rel: 0,
        modestbranding: 1,
        playsinline: 1,
        origin: window.location.origin,
      },
      events: {
        onReady: () => {
          playerReady = true;
          player.setVolume(savedVolume);
          syncTrackToPlayer(true);
          startPlaybackSyncLoop();
        },
        onStateChange: (event) => {
          const YTState = window.YT?.PlayerState;
          if (!YTState) return;

          if (event.data === YTState.PLAYING) {
            userGestureUnlocked = true;
            autoplayOverlay.classList.add('hidden');
            setPlayPauseButton(true);
            pushPlaybackSync(true);
          } else if (event.data === YTState.PAUSED) {
            setPlayPauseButton(false);
            pushPlaybackSync(false);
          } else if (event.data === YTState.ENDED) {
            if (loadedTrackId) {
              socket.emit('host:trackEnded', { trackId: loadedTrackId });
            }
          }
        },
        onError: (event) => {
          if (loadedTrackId) {
            socket.emit('host:trackError', {
              trackId: loadedTrackId,
              code: event.data,
            });
          }
        },
      },
    });
  }

  function pushPlaybackSync(forcePlaying) {
    if (!isAuthenticated || !playerReady || !player) return;
    const YTState = window.YT?.PlayerState;
    const isPlaying =
      typeof forcePlaying === 'boolean'
        ? forcePlaying
        : player.getPlayerState?.() === YTState?.PLAYING;
    const currentTime = Number(player.getCurrentTime?.()) || 0;
    const duration = Number(player.getDuration?.()) || 0;

    socket.emit('host:playbackSync', {
      isPlaying,
      currentTime,
      duration,
    });
  }

  function startPlaybackSyncLoop() {
    if (syncInterval) clearInterval(syncInterval);
    syncInterval = setInterval(() => {
      if (state?.currentTrack) {
        pushPlaybackSync();
      }
    }, 2000);
  }

  function syncTrackToPlayer(forceReload = false) {
    const track = state?.currentTrack || null;

    if (!track) {
      loadedTrackId = null;
      idleOverlay.classList.remove('hidden');
      autoplayOverlay.classList.add('hidden');
      if (playerReady && player?.stopVideo) {
        player.stopVideo();
      }
      return;
    }

    idleOverlay.classList.add('hidden');

    if (!playerReady || !player) return;

    if (forceReload || loadedTrackId !== track.id) {
      loadedTrackId = track.id;
      player.loadVideoById(track.videoId);
      player.setVolume(savedVolume);

      if (!userGestureUnlocked) {
        autoplayOverlay.classList.remove('hidden');
      }
    }
  }

  // --- Auth ---

  fetch(`/api/rooms/${encodeURIComponent(roomId)}/info`)
    .then((r) => r.json())
    .then((info) => {
      if (!info?.ok) {
        showToast('Ruangan tidak ditemukan. Kembali ke daftar ruangan...', 'error');
        setTimeout(() => {
          window.location.href = '/';
        }, 1200);
        return;
      }
      hostRoomNameEl.textContent = info.name;
      pinModalTitle.textContent = `Host — ${info.name}`;
      document.title = `Host: ${info.name} — Lagu`;
    })
    .catch(() => {});

  function authenticateHost(pin, fromUserClick = false) {
    pinSubmitBtn.disabled = true;
    pinError.textContent = '';

    socket.emit('host:auth', { roomId, pin }, (res) => {
      pinSubmitBtn.disabled = false;
      if (res?.notFound) {
        showToast('Ruangan tidak ditemukan.', 'error');
        setTimeout(() => {
          window.location.href = '/';
        }, 1200);
        return;
      }
      if (!res?.ok) {
        isAuthenticated = false;
        localStorage.removeItem(STORAGE_PIN);
        pinModal.classList.remove('hidden');
        pinError.textContent = res?.error || 'PIN salah.';
        return;
      }

      isAuthenticated = true;
      localStorage.setItem(STORAGE_PIN, pin);
      if (fromUserClick) {
        userGestureUnlocked = true;
      }
      pinModal.classList.add('hidden');
      logoutBtn.classList.remove('hidden');
      ensurePlayer();
      syncTrackToPlayer(false);
      fetchNetworkInfo();
      showToast(
        res.asOwner
          ? `Masuk sebagai Owner di ${res.room?.name || roomId}`
          : `Mode Host aktif untuk ${res.room?.name || roomId}!`,
        'success'
      );
    });
  }

  pinForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const pin = pinInput.value.trim();
    if (!pin) return;
    authenticateHost(pin, true);
  });

  logoutBtn.addEventListener('click', () => {
    localStorage.removeItem(STORAGE_PIN);
    isAuthenticated = false;
    socket.emit('host:logout');
    if (playerReady && player?.pauseVideo) {
      player.pauseVideo();
    }
    logoutBtn.classList.add('hidden');
    pinInput.value = '';
    pinModal.classList.remove('hidden');
  });

  activateAudioBtn.addEventListener('click', () => {
    userGestureUnlocked = true;
    autoplayOverlay.classList.add('hidden');
    if (playerReady && player) {
      player.unMute?.();
      player.setVolume?.(savedVolume);
      player.playVideo?.();
    }
  });

  // --- Network Info & QR Share ---

  async function fetchNetworkInfo() {
    try {
      const res = await fetch(`/api/network-info?roomId=${encodeURIComponent(roomId)}`);
      if (res.ok) {
        networkInfo = await res.json();
      }
    } catch {
      // ignore
    }
  }

  function buildRoomRemotePath() {
    const passcode = (state?.room?.passcode || '').trim();
    const base = `/r/${encodeURIComponent(roomId)}`;
    return passcode ? `${base}?code=${encodeURIComponent(passcode)}` : base;
  }

  function resolveShareUrl() {
    const roomPath = buildRoomRemotePath();
    const customPublic = (state?.settings?.publicUrl || networkInfo?.publicUrl || '').trim().replace(/\/+$/, '');
    if (customPublic) {
      return { url: `${customPublic}${roomPath}`, label: 'Menggunakan domain publik' };
    }

    const host = window.location.hostname;
    const isLocalhost = host === 'localhost' || host === '127.0.0.1' || host === '::1';
    if (!isLocalhost) {
      return { url: `${window.location.origin}${roomPath}`, label: 'Menggunakan domain saat ini' };
    }

    const activeTunnel = (networkInfo?.tunnelUrl || '').trim().replace(/\/+$/, '');
    if (activeTunnel) {
      return { url: `${activeTunnel}${roomPath}`, label: 'Otomatis dari Cloudflare Tunnel aktif' };
    }

    const lanUrls = networkInfo?.lanUrls || [];
    if (lanUrls.length > 0) {
      return { url: `${lanUrls[0]}${roomPath}`, label: 'Otomatis mendeteksi Wi-Fi / LAN lokal' };
    }

    return { url: `${window.location.origin}${roomPath}`, label: 'Alamat lokal' };
  }

  async function openQrModal() {
    await fetchNetworkInfo();
    const { url, label } = resolveShareUrl();
    const roomName = state?.room?.name || roomId;
    const passcode = (state?.room?.passcode || '').trim();

    qrModalTitle.textContent = `Join Ruangan: ${roomName}`;
    qrPasscodeWrap.classList.remove('hidden');
    qrPasscodeBadge.textContent = passcode || 'LINK TERBUKA';

    shareUrlInput.value = url;
    qrSourceLabel.textContent = label;
    qrImage.src = `/api/qr?url=${encodeURIComponent(url)}&_=${Date.now()}`;

    const lanUrls = networkInfo?.lanUrls || [];
    const roomPath = buildRoomRemotePath();
    if (lanUrls.length > 0 && window.location.hostname === 'localhost') {
      lanListBox.innerHTML = `
        <div style="font-weight:600;margin-bottom:4px;">Link LAN lokal:</div>
        ${lanUrls.map((u) => `<div>&bull; <code>${escapeHtml(u + roomPath)}</code></div>`).join('')}
      `;
    } else {
      lanListBox.innerHTML = '';
    }

    qrModal.classList.remove('hidden');
  }

  qrPasscodeBadge.addEventListener('click', async () => {
    const code = (state?.room?.passcode || '').trim();
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code);
      showToast(`Passcode "${code}" disalin!`, 'success');
    } catch {
      // ignore
    }
  });

  openQrBtn.addEventListener('click', openQrModal);
  idleQrBtn.addEventListener('click', openQrModal);
  closeQrBtn.addEventListener('click', () => qrModal.classList.add('hidden'));
  qrModal.addEventListener('click', (e) => {
    if (e.target === qrModal) qrModal.classList.add('hidden');
  });

  copyShareBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(shareUrlInput.value);
      showToast('Link Remote berhasil disalin!', 'success');
    } catch {
      shareUrlInput.select();
      document.execCommand('copy');
      showToast('Link disalin!', 'success');
    }
  });

  // --- Rendering ---

  function renderCurrentTrackInfo() {
    const track = state?.currentTrack;
    const threshold = state?.meta?.skipThreshold || 3;
    const hasTrack = Boolean(track);

    btnPlayPause.disabled = !hasTrack;
    btnReplay.disabled = !hasTrack;
    btnSkip.disabled = !hasTrack;

    if (!track) {
      hostTrackTitle.textContent = 'Belum ada lagu diputar';
      hostTrackMeta.innerHTML = '<span>Cari lagu atau paste link YouTube di panel kanan atau dari HP rekan.</span>';
      hostSkipBadge.classList.add('hidden');
      return;
    }

    hostTrackTitle.textContent = track.title;
    hostTrackMeta.innerHTML = `
      <span>${escapeHtml(track.author)}</span>
      <span class="requester-badge">Request: ${escapeHtml(track.requestedBy)}</span>
    `;

    const votes = Array.isArray(track.skipVotes) ? track.skipVotes.length : 0;
    hostSkipBadge.classList.toggle('hidden', votes === 0);
    hostSkipCount.textContent = `${votes}/${threshold}`;
  }

  function renderSettings() {
    const s = state?.settings;
    const r = state?.room;
    if (r) {
      hostRoomNameEl.textContent = r.name;
      hostRoomSubtitleEl.textContent = r.passcode
        ? `Passcode: ${r.passcode} · /r/${r.id}`
        : `Link Terbuka · /r/${r.id}`;
      document.title = `Host: ${r.name} — Lagu`;
      if (remoteLinkBtn) {
        remoteLinkBtn.href = buildRoomRemotePath();
      }
      if (document.activeElement !== settingRoomName) {
        settingRoomName.value = r.name || '';
      }
      if (document.activeElement !== settingRoomPasscode) {
        settingRoomPasscode.value = r.passcode || '';
      }
    }
    if (!s) return;
    settingSortVotes.checked = Boolean(s.sortByVotes);
    settingSkipMode.value = s.skipVoteMode === 'auto' ? 'auto' : 'fixed';
    settingSkipThreshold.value = s.skipVoteThreshold || 3;
    settingSkipThreshold.disabled = s.skipVoteMode === 'auto';

    if (document.activeElement !== settingPublicUrl) {
      settingPublicUrl.value = s.publicUrl || '';
    }
  }

  function renderQueue() {
    const queue = state?.queue || [];
    queueCountEl.textContent = queue.length;
    btnClearQueue.disabled = queue.length === 0;

    if (queue.length === 0) {
      queueList.innerHTML = `
        <div class="empty-state">
          <div class="empty-state-icon">${ICONS.music}</div>
          <div>Antrian kosong.</div>
        </div>`;
      return;
    }

    queueList.innerHTML = queue
      .map((item, idx) => {
        const votes = item.upvotes?.length || 0;
        return `
          <div class="track-item">
            <div class="track-rank">#${idx + 1}</div>
            <img class="track-thumb" src="${escapeHtml(item.thumbnail)}" alt="" loading="lazy" />
            <div class="track-body">
              <div class="track-title">${escapeHtml(item.title)}</div>
              <div class="track-sub">
                <span class="requester-badge">${escapeHtml(item.requestedBy)}</span>
                <span>&uarr; ${votes}</span>
                ${item.pinnedTop ? '<span class="pinned-badge">Prioritas</span>' : ''}
              </div>
            </div>
            <div class="track-actions">
              <button class="btn btn-secondary btn-icon" data-action="playNow" data-id="${escapeHtml(item.id)}" title="Putar sekarang" aria-label="Putar sekarang">${ICONS.play}</button>
              <button class="btn btn-secondary btn-icon" data-action="moveTop" data-id="${escapeHtml(item.id)}" title="Naikkan ke #1" aria-label="Naikkan ke #1">${ICONS.up}</button>
              <button class="btn btn-danger btn-icon" data-action="remove" data-id="${escapeHtml(item.id)}" title="Hapus dari antrian" aria-label="Hapus">${ICONS.trash}</button>
            </div>
          </div>`;
      })
      .join('');
  }

  function renderHistory() {
    const history = state?.history || [];
    historyCountEl.textContent = history.length;
    btnClearHistory.disabled = history.length === 0;

    if (history.length === 0) {
      historyList.innerHTML = `
        <div class="empty-state">
          <div class="empty-state-icon">${ICONS.clock}</div>
          <div>Belum ada riwayat lagu.</div>
        </div>`;
      return;
    }

    historyList.innerHTML = history
      .map(
        (item) => `
          <div class="track-item">
            <img class="track-thumb" src="${escapeHtml(item.thumbnail)}" alt="" loading="lazy" />
            <div class="track-body">
              <div class="track-title">${escapeHtml(item.title)}</div>
              <div class="track-sub">
                <span>${escapeHtml(item.author)}</span>
                <span class="requester-badge">${escapeHtml(item.requestedBy)}</span>
              </div>
            </div>
            <div class="track-actions">
              <button
                class="btn btn-secondary btn-xs"
                data-action="requeue"
                data-vid="${escapeHtml(item.videoId)}"
                data-title="${escapeHtml(item.title)}"
                data-author="${escapeHtml(item.author)}"
                data-thumb="${escapeHtml(item.thumbnail)}"
                type="button"
              >
                ${ICONS.plus} Queue
              </button>
            </div>
          </div>`
      )
      .join('');
  }

  function looksLikeYouTubeUrl(text) {
    return /(?:https?:\/\/)?(?:www\.|m\.|music\.)?(?:youtube\.com\/|youtu\.be\/)/i.test(text || '');
  }

  function updateHostAddLabel() {
    hostAddBtn.textContent = looksLikeYouTubeUrl(hostUrlInput.value.trim()) ? 'Tambah' : 'Cari';
  }

  function getTrackStatus(videoId) {
    if (!state) return null;
    if (state.currentTrack?.videoId === videoId) return 'playing';
    if ((state.queue || []).some((item) => item.videoId === videoId)) return 'queued';
    return null;
  }

  function renderHostSearchResults() {
    if (!hostSearchResults || hostSearchResults.length === 0) {
      if (hostSearchQuery) {
        hostSearchWrap.classList.remove('hidden');
        hostSearchTitle.textContent = `Tidak ada hasil untuk "${hostSearchQuery}"`;
        hostSearchList.innerHTML = '<div class="empty-state" style="padding:14px;">Coba kata kunci lain.</div>';
      }
      return;
    }

    hostSearchWrap.classList.remove('hidden');
    hostSearchList.innerHTML = hostSearchResults
      .map((item) => {
        const status = getTrackStatus(item.videoId);
        let actionHtml = `
          <button class="btn btn-primary btn-xs" data-action="host-add-search" data-vid="${escapeHtml(item.videoId)}" type="button">
            ${ICONS.plus} Queue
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

  async function performHostSearch(query) {
    if (query.length < 2) {
      hostAddFeedback.textContent = 'Ketik minimal 2 karakter.';
      hostAddFeedback.className = 'form-hint error';
      return;
    }

    hostAddBtn.disabled = true;
    hostAddBtn.textContent = '...';
    hostAddFeedback.textContent = `Mencari "${query}"...`;
    hostAddFeedback.className = 'form-hint';

    try {
      const res = await fetch(
        `/api/search?q=${encodeURIComponent(query)}&music=${hostMusicOnly ? '1' : '0'}&roomId=${encodeURIComponent(roomId)}`
      );
      const data = await res.json();
      if (!res.ok || !data.ok) {
        hostAddFeedback.textContent = data.error || 'Gagal mencari lagu.';
        hostAddFeedback.className = 'form-hint error';
        return;
      }

      hostSearchQuery = query;
      hostSearchResults = data.results || [];
      hostSearchTitle.textContent = `Hasil untuk "${query}" (${hostSearchResults.length})`;
      hostAddFeedback.textContent = '';
      renderHostSearchResults();
    } catch {
      hostAddFeedback.textContent = 'Gagal terhubung ke server pencarian.';
      hostAddFeedback.className = 'form-hint error';
    } finally {
      hostAddBtn.disabled = false;
      updateHostAddLabel();
    }
  }

  function renderAll() {
    if (!state) return;
    const online = state.meta?.activeListeners ?? 0;
    onlineCountEl.textContent = `${online} rekan online`;
    renderCurrentTrackInfo();
    renderSettings();
    renderQueue();
    renderHistory();
    if (!hostSearchWrap.classList.contains('hidden')) {
      renderHostSearchResults();
    }
    if (isAuthenticated) {
      syncTrackToPlayer(false);
    }
  }

  // --- Controls ---

  btnPlayPause.addEventListener('click', () => {
    if (!playerReady || !player) return;
    const YTState = window.YT?.PlayerState;
    const isPlaying = player.getPlayerState?.() === YTState?.PLAYING;
    socket.emit('host:command', { action: isPlaying ? 'pause' : 'play' });
  });

  btnReplay.addEventListener('click', () => {
    socket.emit('host:command', { action: 'replay' });
  });

  btnSkip.addEventListener('click', () => {
    socket.emit('host:skip', {}, (res) => {
      if (!res?.ok) showToast(res?.error || 'Gagal skip', 'error');
    });
  });

  function applyVolume(val) {
    savedVolume = Math.max(0, Math.min(100, Number(val) || 0));
    localStorage.setItem(STORAGE_VOLUME, String(savedVolume));
    volumeSlider.value = savedVolume;
    volumeValue.textContent = `${savedVolume}%`;
    btnMute.innerHTML = savedVolume === 0 ? ICONS.volMute : savedVolume < 50 ? ICONS.volLow : ICONS.volHigh;
    if (playerReady && player) {
      if (savedVolume === 0) {
        player.mute?.();
      } else {
        player.unMute?.();
        player.setVolume?.(savedVolume);
      }
    }
  }

  applyVolume(savedVolume);
  volumeSlider.addEventListener('input', (e) => applyVolume(e.target.value));
  btnMute.addEventListener('click', () => {
    if (!playerReady || !player) return;
    if (player.isMuted?.() || savedVolume === 0) {
      applyVolume(savedVolume === 0 ? 70 : savedVolume);
    } else {
      player.mute?.();
      btnMute.innerHTML = ICONS.volMute;
      volumeValue.textContent = '0%';
    }
  });

  // Settings events
  settingSortVotes.addEventListener('change', () => {
    socket.emit('host:updateSettings', { sortByVotes: settingSortVotes.checked });
  });

  settingSkipMode.addEventListener('change', () => {
    const mode = settingSkipMode.value;
    settingSkipThreshold.disabled = mode === 'auto';
    socket.emit('host:updateSettings', { skipVoteMode: mode });
  });

  settingSkipThreshold.addEventListener('change', () => {
    const val = Number(settingSkipThreshold.value);
    if (val >= 1 && val <= 50) {
      socket.emit('host:updateSettings', { skipVoteThreshold: val });
    }
  });

  roomMetaForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const newName = settingRoomName.value.trim();
    const newPasscode = settingRoomPasscode.value.trim();
    const newPin = settingRoomPin.value.trim();

    socket.emit(
      'host:updateRoomMeta',
      {
        name: newName,
        passcode: newPasscode,
        ...(newPin ? { hostPin: newPin } : {}),
      },
      (res) => {
        if (!res?.ok) {
          showToast(res?.error || 'Gagal menyimpan pengaturan ruangan', 'error');
          return;
        }
        if (newPin) {
          localStorage.setItem(STORAGE_PIN, newPin);
          settingRoomPin.value = '';
        }
        showToast('Identitas & passcode ruangan berhasil disimpan!', 'success');
      }
    );
  });

  btnDeleteRoom.addEventListener('click', () => {
    const roomName = state?.room?.name || roomId;
    if (!confirm(`Hapus ruangan "${roomName}" secara permanen? Semua antrian & history ruangan ini akan hilang.`)) {
      return;
    }
    socket.emit('host:deleteRoom', {}, (res) => {
      if (!res?.ok) {
        showToast(res?.error || 'Gagal menghapus ruangan', 'error');
        return;
      }
      localStorage.removeItem(STORAGE_PIN);
      showToast(`Ruangan "${roomName}" dihapus.`, 'warning');
      window.location.href = '/';
    });
  });

  publicUrlForm.addEventListener('submit', (e) => {
    e.preventDefault();
    socket.emit(
      'host:updateSettings',
      { publicUrl: settingPublicUrl.value.trim() },
      (res) => {
        if (res?.ok) {
          showToast('URL publik QR berhasil disimpan!', 'success');
        }
      }
    );
  });

  hostUrlInput.addEventListener('input', updateHostAddLabel);

  hostFilterMusic.addEventListener('click', () => {
    hostMusicOnly = true;
    hostFilterMusic.classList.add('active');
    hostFilterAll.classList.remove('active');
    if (hostSearchQuery && !hostSearchWrap.classList.contains('hidden')) {
      performHostSearch(hostSearchQuery);
    }
  });

  hostFilterAll.addEventListener('click', () => {
    hostMusicOnly = false;
    hostFilterAll.classList.add('active');
    hostFilterMusic.classList.remove('active');
    if (hostSearchQuery && !hostSearchWrap.classList.contains('hidden')) {
      performHostSearch(hostSearchQuery);
    }
  });

  hostCloseSearch.addEventListener('click', () => {
    hostSearchWrap.classList.add('hidden');
    hostSearchResults = [];
    hostSearchQuery = '';
  });

  hostAddForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const raw = hostUrlInput.value.trim();
    if (!raw) return;

    if (!looksLikeYouTubeUrl(raw)) {
      performHostSearch(raw);
      return;
    }

    hostAddBtn.disabled = true;
    hostAddFeedback.textContent = 'Mengambil info video...';
    hostAddFeedback.className = 'form-hint';

    socket.emit('queue:add', { url: raw, requestedBy: 'Host', clientId: 'host' }, (res) => {
      hostAddBtn.disabled = false;
      updateHostAddLabel();
      if (!res?.ok) {
        hostAddFeedback.textContent = res?.error || 'Gagal menambahkan lagu.';
        hostAddFeedback.className = 'form-hint error';
        return;
      }
      hostUrlInput.value = '';
      updateHostAddLabel();
      hostAddFeedback.textContent = `Ditambahkan: ${res.item.title}`;
      hostAddFeedback.className = 'form-hint success';
    });
  });

  hostSearchList.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-action="host-add-search"]');
    if (!btn) return;
    const picked = hostSearchResults.find((r) => r.videoId === btn.dataset.vid);
    if (!picked) return;

    btn.disabled = true;
    btn.textContent = '...';
    socket.emit(
      'queue:add',
      {
        url: picked.url,
        requestedBy: 'Host',
        clientId: 'host',
        metadata: {
          title: picked.title,
          author: picked.author,
          thumbnail: picked.thumbnail,
        },
      },
      (res) => {
        if (!res?.ok) {
          btn.disabled = false;
          btn.innerHTML = `${ICONS.plus} Queue`;
          showToast(res?.error || 'Gagal menambahkan lagu', 'error');
          return;
        }
        renderHostSearchResults();
      }
    );
  });

  function switchTab(tab) {
    const isQueue = tab === 'queue';
    tabQueueBtn.classList.toggle('active', isQueue);
    tabHistoryBtn.classList.toggle('active', !isQueue);
    queueToolbar.classList.toggle('hidden', !isQueue);
    queueList.classList.toggle('hidden', !isQueue);
    historyToolbar.classList.toggle('hidden', isQueue);
    historyList.classList.toggle('hidden', isQueue);
  }

  tabQueueBtn.addEventListener('click', () => switchTab('queue'));
  tabHistoryBtn.addEventListener('click', () => switchTab('history'));

  queueList.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    const id = btn.dataset.id;
    const action = btn.dataset.action;

    if (action === 'playNow') {
      socket.emit('host:playNow', { itemId: id });
    } else if (action === 'moveTop') {
      socket.emit('host:moveTop', { itemId: id });
    } else if (action === 'remove') {
      socket.emit('host:remove', { itemId: id });
    }
  });

  historyList.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-action="requeue"]');
    if (!btn) return;
    socket.emit(
      'queue:requeue',
      {
        videoId: btn.dataset.vid,
        title: btn.dataset.title,
        author: btn.dataset.author,
        thumbnail: btn.dataset.thumb,
        requestedBy: 'Host',
        clientId: 'host',
      },
      (res) => {
        if (!res?.ok) showToast(res?.error || 'Gagal antrikan ulang', 'error');
      }
    );
  });

  btnClearQueue.addEventListener('click', () => {
    if (!confirm('Kosongkan seluruh antrian lagu?')) return;
    socket.emit('host:clearQueue');
  });

  btnClearHistory.addEventListener('click', () => {
    if (!confirm('Hapus seluruh riwayat lagu?')) return;
    socket.emit('host:clearHistory');
  });

  // --- Socket Events ---

  socket.on('connect', () => {
    connDot.className = 'dot online';
    const savedPin = localStorage.getItem(STORAGE_PIN);
    if (savedPin) {
      authenticateHost(savedPin, false);
    }
  });

  socket.on('disconnect', () => {
    connDot.className = 'dot offline';
  });

  socket.on('state:update', (newState) => {
    state = newState;
    renderAll();
  });

  socket.on('room:deleted', (payload) => {
    localStorage.removeItem(STORAGE_PIN);
    const who = payload?.reason === 'idle' ? 'otomatis karena tidak aktif' : payload?.reason === 'admin' ? 'oleh Owner' : 'oleh Host';
    showToast(`Ruangan "${payload?.name || roomId}" dihapus ${who}.`, 'warning');
    if (playerReady && player?.stopVideo) player.stopVideo();
    setTimeout(() => {
      window.location.href = '/';
    }, 1500);
  });

  socket.on('host:loadTrack', () => {
    if (isAuthenticated) {
      syncTrackToPlayer(false);
    }
  });

  socket.on('host:playerCommand', ({ action }) => {
    if (!isAuthenticated || !playerReady || !player) return;
    if (action === 'play') {
      userGestureUnlocked = true;
      autoplayOverlay.classList.add('hidden');
      player.playVideo?.();
    } else if (action === 'pause') {
      player.pauseVideo?.();
    } else if (action === 'replay') {
      player.seekTo?.(0, true);
      player.playVideo?.();
    }
  });

  socket.on('toast', (payload) => {
    if (payload?.message) {
      showToast(payload.message, payload.type || 'info');
    }
  });
})();
