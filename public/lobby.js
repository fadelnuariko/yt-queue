(() => {
  const socket = io({ reconnection: true, reconnectionDelay: 1000 });

  let lobbyData = { maxRooms: 10, roomCount: 0, rooms: [] };
  let usePasscode = true;

  const connDot = document.getElementById('conn-dot');
  const roomQuotaLabel = document.getElementById('room-quota-label');
  const quotaMeterText = document.getElementById('quota-meter-text');
  const quotaBarFill = document.getElementById('quota-bar-fill');
  const openCreateBtn = document.getElementById('open-create-btn');
  const heroCreateBtn = document.getElementById('hero-create-btn');
  const joinCodeForm = document.getElementById('join-code-form');
  const joinCodeInput = document.getElementById('join-code-input');
  const joinCodeBtn = document.getElementById('join-code-btn');
  const joinCodeFeedback = document.getElementById('join-code-feedback');
  const hostModeBanner = document.getElementById('host-mode-banner');
  const roomsGrid = document.getElementById('rooms-grid');
  const roomsSubtitle = document.getElementById('rooms-subtitle');

  const createModal = document.getElementById('create-modal');
  const createRoomForm = document.getElementById('create-room-form');
  const roomNameInput = document.getElementById('room-name-input');
  const accessPasscodeBtn = document.getElementById('access-passcode-btn');
  const accessLinkBtn = document.getElementById('access-link-btn');
  const passcodeField = document.getElementById('passcode-field');
  const roomPasscodeInput = document.getElementById('room-passcode-input');
  const roomPinInput = document.getElementById('room-pin-input');
  const createError = document.getElementById('create-error');
  const createCancelBtn = document.getElementById('create-cancel-btn');
  const createSubmitBtn = document.getElementById('create-submit-btn');

  if (window.location.pathname === '/host') {
    hostModeBanner.classList.remove('hidden');
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  const ICONS = {
    lock: '<svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>',
    link: '<svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>',
    music: '<svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>',
    list: '<svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>',
    users: '<svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>',
    tv: '<svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>',
  };

  function renderLobby() {
    const { rooms = [], maxRooms = 10, roomCount = 0 } = lobbyData;
    const isFull = roomCount >= maxRooms;
    const pct = Math.min(100, Math.round((roomCount / Math.max(1, maxRooms)) * 100));

    roomQuotaLabel.textContent = `${roomCount} / ${maxRooms} ruangan`;
    quotaMeterText.textContent = `${roomCount} / ${maxRooms}`;
    quotaBarFill.style.width = `${pct}%`;

    roomsSubtitle.textContent = isFull
      ? `Batas maksimal ${maxRooms} ruangan tercapai`
      : `Tersedia ${maxRooms - roomCount} slot ruangan lagi`;

    openCreateBtn.disabled = isFull;
    heroCreateBtn.disabled = isFull;
    heroCreateBtn.textContent = isFull
      ? `Slot Ruangan Penuh (${roomCount}/${maxRooms})`
      : 'Buat Ruangan Baru';

    if (rooms.length === 0) {
      roomsGrid.innerHTML = `
        <div class="empty-state" style="grid-column:1 / -1;">
          <div class="empty-state-icon">${ICONS.music}</div>
          <div>Belum ada ruangan aktif. Klik <strong>Buat Ruangan</strong> untuk memulai!</div>
        </div>`;
      return;
    }

    roomsGrid.innerHTML = rooms
      .map((room) => {
        const npHtml = room.currentTrack
          ? `
            <div class="room-np-mini">
              <img src="${escapeHtml(room.currentTrack.thumbnail)}" alt="" loading="lazy" />
              <div style="min-width:0;flex:1;">
                <div class="track-title" style="font-size:13px;-webkit-line-clamp:1;">${escapeHtml(room.currentTrack.title)}</div>
                <div class="track-sub" style="font-size:11.5px;">${escapeHtml(room.currentTrack.author)}</div>
              </div>
            </div>`
          : `
            <div class="room-np-mini" style="color:var(--text-dim);font-size:12.5px;">
              ${ICONS.music}
              <span>Belum ada lagu diputar</span>
            </div>`;

        return `
          <article class="room-card">
            <div class="room-card-top">
              <div style="min-width:0;">
                <h3 class="room-name">${escapeHtml(room.name)}</h3>
                <div class="room-meta-line">
                  <span class="room-access-tag">
                    ${room.hasPasscode ? `${ICONS.lock} Passcode` : `${ICONS.link} Link Terbuka`}
                  </span>
                  <span>&middot; /r/${escapeHtml(room.id)}</span>
                </div>
              </div>
              <span class="pill pill-sm">
                <span class="dot ${room.hostConnected ? 'online' : 'offline'}"></span>
                ${room.hostConnected ? 'Aktif' : 'Offline'}
              </span>
            </div>

            ${npHtml}

            <div class="room-stats">
              <span class="room-stat">${ICONS.list} <strong>${room.queueLength}</strong> antrian</span>
              <span class="room-stat">${ICONS.users} <strong>${room.activeListeners}</strong> online</span>
            </div>

            <div class="room-card-footer">
              <a class="btn btn-primary btn-sm" style="flex:1;" href="/r/${encodeURIComponent(room.id)}">
                Masuk Remote
              </a>
              <a class="btn btn-secondary btn-sm" href="/host/${encodeURIComponent(room.id)}" title="Buka layar Host Player">
                ${ICONS.tv} Host
              </a>
            </div>
          </article>`;
      })
      .join('');
  }

  // Join by passcode
  joinCodeForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const code = joinCodeInput.value.trim();
    if (!code) return;

    joinCodeBtn.disabled = true;
    joinCodeFeedback.textContent = 'Mencari ruangan...';
    joinCodeFeedback.className = 'form-hint';

    try {
      const res = await fetch('/api/rooms/lookup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: code }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        joinCodeFeedback.textContent = data.error || 'Passcode tidak valid.';
        joinCodeFeedback.className = 'form-hint error';
        return;
      }

      const target = data.passcode
        ? `/r/${encodeURIComponent(data.roomId)}?code=${encodeURIComponent(data.passcode)}`
        : `/r/${encodeURIComponent(data.roomId)}`;
      window.location.href = target;
    } catch {
      joinCodeFeedback.textContent = 'Gagal terhubung ke server.';
      joinCodeFeedback.className = 'form-hint error';
    } finally {
      joinCodeBtn.disabled = false;
    }
  });

  // Create room modal
  function setAccessMode(requirePass) {
    usePasscode = requirePass;
    accessPasscodeBtn.classList.toggle('active', requirePass);
    accessLinkBtn.classList.toggle('active', !requirePass);
    passcodeField.classList.toggle('hidden', !requirePass);
  }

  accessPasscodeBtn.addEventListener('click', () => setAccessMode(true));
  accessLinkBtn.addEventListener('click', () => setAccessMode(false));

  function openCreateModal() {
    if (lobbyData.roomCount >= lobbyData.maxRooms) return;
    createError.textContent = '';
    roomNameInput.value = '';
    roomPasscodeInput.value = '';
    setAccessMode(true);
    createModal.classList.remove('hidden');
    setTimeout(() => roomNameInput.focus(), 40);
  }

  openCreateBtn.addEventListener('click', openCreateModal);
  heroCreateBtn.addEventListener('click', openCreateModal);
  createCancelBtn.addEventListener('click', () => createModal.classList.add('hidden'));
  createModal.addEventListener('click', (e) => {
    if (e.target === createModal) createModal.classList.add('hidden');
  });

  createRoomForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    createError.textContent = '';
    createSubmitBtn.disabled = true;
    createSubmitBtn.textContent = 'Membuat...';

    const payload = {
      name: roomNameInput.value.trim(),
      usePasscode,
      passcode: usePasscode ? roomPasscodeInput.value.trim() : '',
      hostPin: roomPinInput.value.trim(),
    };

    try {
      const res = await fetch('/api/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        createError.textContent = data.error || 'Gagal membuat ruangan.';
        return;
      }

      localStorage.setItem(`ytq_host_pin_${data.room.id}`, payload.hostPin);
      window.location.href = `/host/${encodeURIComponent(data.room.id)}`;
    } catch {
      createError.textContent = 'Gagal terhubung ke server.';
    } finally {
      createSubmitBtn.disabled = false;
      createSubmitBtn.textContent = 'Buat & Buka Host';
    }
  });

  // Socket live updates
  socket.on('connect', () => {
    connDot.className = 'dot online';
    socket.emit('lobby:subscribe');
  });

  socket.on('disconnect', () => {
    connDot.className = 'dot offline';
  });

  socket.on('lobby:update', (data) => {
    lobbyData = data;
    renderLobby();
  });

  fetch('/api/rooms')
    .then((r) => r.json())
    .then((data) => {
      lobbyData = data;
      renderLobby();
    })
    .catch(() => {});
})();
