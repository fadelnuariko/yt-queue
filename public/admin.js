(() => {
  const SESSION_KEY = 'ytq_admin_pin';
  let adminPin = (sessionStorage.getItem(SESSION_KEY) || '').trim();
  let lastData = null;

  const socket = io({ reconnection: true, reconnectionDelay: 1000 });

  // DOM refs
  const adminContent = document.getElementById('admin-content');
  const refreshBtn = document.getElementById('refresh-btn');
  const logoutBtn = document.getElementById('admin-logout-btn');
  const statRooms = document.getElementById('stat-rooms');
  const statRoomsSub = document.getElementById('stat-rooms-sub');
  const statHosts = document.getElementById('stat-hosts');
  const statListeners = document.getElementById('stat-listeners');
  const statIdle = document.getElementById('stat-idle');
  const statIdleSub = document.getElementById('stat-idle-sub');
  const roomsGrid = document.getElementById('admin-rooms-grid');

  const pinModal = document.getElementById('admin-pin-modal');
  const pinForm = document.getElementById('admin-pin-form');
  const pinInput = document.getElementById('admin-pin-input');
  const pinError = document.getElementById('admin-pin-error');
  const pinSubmit = document.getElementById('admin-pin-submit');

  const editModal = document.getElementById('edit-modal');
  const editModalTitle = document.getElementById('edit-modal-title');
  const editForm = document.getElementById('edit-room-form');
  const editRoomId = document.getElementById('edit-room-id');
  const editNameInput = document.getElementById('edit-name-input');
  const editPasscodeInput = document.getElementById('edit-passcode-input');
  const editPinInput = document.getElementById('edit-pin-input');
  const editError = document.getElementById('edit-error');
  const editCancelBtn = document.getElementById('edit-cancel-btn');
  const editSubmitBtn = document.getElementById('edit-submit-btn');

  const toastContainer = document.getElementById('toast-container');

  const ICONS = {
    copy: '<svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
    tv: '<svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>',
    edit: '<svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>',
    trash: '<svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>',
    music: '<svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>',
    shield: '<svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>',
  };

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
    }, 3200);
  }

  function formatRelative(ts) {
    if (!ts) return '-';
    const diff = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diff < 60) return 'baru saja';
    const mins = Math.floor(diff / 60);
    if (mins < 60) return `${mins} menit lalu`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `${hrs} jam lalu`;
    return `${Math.floor(hrs / 24)} hari lalu`;
  }

  function formatCountdown(expiresAt) {
    if (!expiresAt) return '';
    const remMs = expiresAt - Date.now();
    if (remMs <= 0) return 'segera dihapus otomatis';
    const mins = Math.ceil(remMs / 60000);
    if (mins < 60) return `hapus otomatis dlm ~${mins} menit`;
    const hrs = Math.floor(mins / 60);
    const remM = mins % 60;
    return `hapus otomatis dlm ~${hrs}j ${remM}m`;
  }

  async function adminFetch(url, options = {}) {
    const headers = {
      ...(options.headers || {}),
      'x-admin-pin': adminPin,
    };
    const res = await fetch(url, { ...options, headers });
    const data = await res.json().catch(() => ({}));
    return { res, data };
  }

  function lockAdmin(errorMsg = '') {
    adminPin = '';
    sessionStorage.removeItem(SESSION_KEY);
    adminContent.classList.add('hidden');
    refreshBtn.classList.add('hidden');
    logoutBtn.classList.add('hidden');
    pinError.textContent = errorMsg;
    pinModal.classList.remove('hidden');
    setTimeout(() => pinInput.focus(), 40);
  }

  function unlockAdmin() {
    pinModal.classList.add('hidden');
    adminContent.classList.remove('hidden');
    refreshBtn.classList.remove('hidden');
    logoutBtn.classList.remove('hidden');
  }

  function renderAdminDashboard(data) {
    lastData = data;
    const rooms = data.rooms || [];
    const maxRooms = data.maxRooms || 10;
    const hostsActive = rooms.filter((r) => r.hostConnected).length;
    const totalListeners = rooms.reduce((sum, r) => sum + (r.activeListeners || 0), 0);

    statRooms.textContent = `${rooms.length} / ${maxRooms}`;
    statRoomsSub.textContent =
      rooms.length >= maxRooms ? 'Kuota penuh' : `Tersedia ${maxRooms - rooms.length} slot`;
    statHosts.textContent = String(hostsActive);
    statListeners.textContent = String(totalListeners);

    if (data.idleMinutes > 0) {
      statIdle.textContent = `${data.idleMinutes} menit`;
      const prot = (data.protectedRooms || []).join(', ');
      statIdleSub.textContent = prot ? `Dilindungi: ${prot}` : 'Semua ruangan ikut auto-hapus';
    } else {
      statIdle.textContent = 'Nonaktif';
      statIdleSub.textContent = 'Isi ROOM_IDLE_MINUTES di .env';
    }

    if (rooms.length === 0) {
      roomsGrid.innerHTML = `
        <div class="empty-state" style="grid-column:1 / -1;">
          <div class="empty-state-icon">${ICONS.music}</div>
          <div>Tidak ada ruangan aktif saat ini.</div>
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

        const idleText = room.idleExpiresAt ? formatCountdown(room.idleExpiresAt) : '';

        return `
          <article class="room-card">
            <div class="room-card-top">
              <div style="min-width:0;">
                <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                  <h3 class="room-name">${escapeHtml(room.name)}</h3>
                  ${room.protected ? `<span class="tag-protected">${ICONS.shield} Dilindungi</span>` : ''}
                </div>
                <div class="room-meta-line">
                  <span>/r/${escapeHtml(room.id)}</span>
                  <span>&middot; aktif ${formatRelative(room.lastActivityAt)}</span>
                </div>
              </div>
              <span class="pill pill-sm">
                <span class="dot ${room.hostConnected ? 'online' : 'offline'}"></span>
                ${room.hostConnected ? 'Host Aktif' : 'Offline'}
              </span>
            </div>

            ${npHtml}

            <div class="cred-grid">
              <div class="cred-item">
                <span class="cred-label">Passcode</span>
                <div class="cred-value-row">
                  <span class="cred-value ${room.passcode ? '' : 'muted'}">
                    ${room.passcode ? escapeHtml(room.passcode) : 'Link Terbuka'}
                  </span>
                  ${
                    room.passcode
                      ? `<button class="icon-btn" type="button" data-copy="${escapeHtml(room.passcode)}" title="Salin passcode">${ICONS.copy}</button>`
                      : ''
                  }
                </div>
              </div>

              <div class="cred-item">
                <span class="cred-label">PIN Host</span>
                <div class="cred-value-row">
                  <span class="cred-value">${escapeHtml(room.hostPin)}</span>
                  <button class="icon-btn" type="button" data-copy="${escapeHtml(room.hostPin)}" title="Salin PIN Host">${ICONS.copy}</button>
                </div>
              </div>
            </div>

            <div class="room-stats" style="justify-content:space-between;flex-wrap:wrap;">
              <span>Antrian: <strong>${room.queueLength}</strong> &middot; Online: <strong>${room.activeListeners}</strong></span>
              ${idleText ? `<span class="idle-note">${escapeHtml(idleText)}</span>` : ''}
            </div>

            <div class="room-card-footer">
              <button class="btn btn-secondary btn-sm" style="flex:1;" type="button" data-action="open-host" data-id="${escapeHtml(room.id)}">
                ${ICONS.tv} Buka Host
              </button>
              <button class="btn btn-secondary btn-sm" type="button" data-action="edit" data-id="${escapeHtml(room.id)}" title="Edit ruangan">
                ${ICONS.edit}
              </button>
              <button class="btn btn-danger btn-sm" type="button" data-action="delete" data-id="${escapeHtml(room.id)}" title="Hapus ruangan">
                ${ICONS.trash} Hapus
              </button>
            </div>
          </article>`;
      })
      .join('');
  }

  async function loadRooms() {
    if (!adminPin) return;
    const { res, data } = await adminFetch('/api/admin/rooms');
    if (res.status === 401 || res.status === 429 || res.status === 503) {
      lockAdmin(data.error || 'Sesi Owner berakhir.');
      return;
    }
    if (!res.ok || !data.ok) {
      showToast(data.error || 'Gagal memuat ruangan.', 'error');
      return;
    }
    unlockAdmin();
    renderAdminDashboard(data);
  }

  async function tryLogin(pin) {
    pinSubmit.disabled = true;
    pinError.textContent = '';
    adminPin = pin.trim();

    try {
      const { res, data } = await adminFetch('/api/admin/verify', { method: 'POST' });
      if (!res.ok || !data.ok) {
        adminPin = '';
        sessionStorage.removeItem(SESSION_KEY);
        pinError.textContent = data.error || 'PIN Owner salah.';
        return;
      }

      sessionStorage.setItem(SESSION_KEY, adminPin);
      await loadRooms();
      showToast('Masuk sebagai Owner.', 'success');
    } catch {
      pinError.textContent = 'Gagal terhubung ke server.';
    } finally {
      pinSubmit.disabled = false;
    }
  }

  pinForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const val = pinInput.value.trim();
    if (!val) return;
    tryLogin(val);
  });

  logoutBtn.addEventListener('click', () => {
    pinInput.value = '';
    lockAdmin('');
  });

  refreshBtn.addEventListener('click', loadRooms);

  // Room card delegated actions
  roomsGrid.addEventListener('click', async (e) => {
    const copyBtn = e.target.closest('button[data-copy]');
    if (copyBtn) {
      const text = copyBtn.dataset.copy;
      try {
        await navigator.clipboard.writeText(text);
        showToast(`Disalin: ${text}`, 'success');
      } catch {
        // ignore
      }
      return;
    }

    const actionBtn = e.target.closest('button[data-action]');
    if (!actionBtn) return;
    const action = actionBtn.dataset.action;
    const roomId = actionBtn.dataset.id;
    const room = (lastData?.rooms || []).find((r) => r.id === roomId);
    if (!room) return;

    if (action === 'open-host') {
      // Owner PIN unlocks any room's Host page automatically
      localStorage.setItem(`ytq_host_pin_${roomId}`, adminPin);
      window.location.href = `/host/${encodeURIComponent(roomId)}`;
      return;
    }

    if (action === 'edit') {
      editRoomId.value = room.id;
      editModalTitle.textContent = `Edit Ruangan — ${room.name}`;
      editNameInput.value = room.name;
      editPasscodeInput.value = room.passcode || '';
      editPinInput.value = '';
      editError.textContent = '';
      editModal.classList.remove('hidden');
      setTimeout(() => editNameInput.focus(), 40);
      return;
    }

    if (action === 'delete') {
      const warn = room.protected
        ? `Ruangan "${room.name}" berstatus DILINDUNGI dari auto-hapus. Tetap hapus secara permanen?`
        : `Hapus ruangan "${room.name}" (/r/${room.id}) secara permanen? Semua antrian & history akan hilang.`;
      if (!confirm(warn)) return;

      actionBtn.disabled = true;
      const { res, data } = await adminFetch(`/api/admin/rooms/${encodeURIComponent(roomId)}`, {
        method: 'DELETE',
      });
      if (!res.ok || !data.ok) {
        actionBtn.disabled = false;
        showToast(data.error || 'Gagal menghapus ruangan.', 'error');
        return;
      }
      showToast(`Ruangan "${room.name}" dihapus.`, 'warning');
      await loadRooms();
    }
  });

  // Edit room modal submit
  editCancelBtn.addEventListener('click', () => editModal.classList.add('hidden'));
  editModal.addEventListener('click', (e) => {
    if (e.target === editModal) editModal.classList.add('hidden');
  });

  editForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    editError.textContent = '';
    editSubmitBtn.disabled = true;

    const id = editRoomId.value;
    const payload = {
      name: editNameInput.value.trim(),
      passcode: editPasscodeInput.value.trim(),
      ...(editPinInput.value.trim() ? { hostPin: editPinInput.value.trim() } : {}),
    };

    try {
      const { res, data } = await adminFetch(`/api/admin/rooms/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!res.ok || !data.ok) {
        editError.textContent = data.error || 'Gagal menyimpan perubahan.';
        return;
      }
      editModal.classList.add('hidden');
      showToast('Ruangan berhasil diperbarui.', 'success');
      await loadRooms();
    } catch {
      editError.textContent = 'Gagal terhubung ke server.';
    } finally {
      editSubmitBtn.disabled = false;
    }
  });

  // Real-time refresh whenever rooms change
  socket.on('connect', () => {
    socket.emit('lobby:subscribe');
  });

  socket.on('lobby:update', () => {
    if (adminPin && !adminContent.classList.contains('hidden')) {
      loadRooms();
    }
  });

  // Auto-login if PIN already in sessionStorage
  if (adminPin) {
    loadRooms();
  } else {
    setTimeout(() => pinInput.focus(), 60);
  }
})();
