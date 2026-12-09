export default {
_friendsIds() {
  try { const ids = JSON.parse(this._userPrefs?.friends || '[]'); return Array.isArray(ids) ? ids.filter(Number.isInteger) : []; } catch { return []; }
},
_friendsIs(id) {
  return this._friendsIds().includes(Number(id));
},
_friendsSave(ids) {
  if (!this._userPrefs) this._userPrefs = {};
  const value = JSON.stringify([...new Set(ids)]);
  ids.length ? (this._userPrefs.friends = value, this.socket.emit('set-preference', { key: 'friends', value })) : (delete this._userPrefs.friends, this.socket.emit('delete-preference', { key: 'friends' }));
  this._friendsRender();
},
_friendsToggle(id) {
  const n = Number(id), ids = this._friendsIds();
  this._friendsSave(ids.includes(n) ? ids.filter(x => x !== n) : [...ids, n]);
  this._showToast(t(ids.includes(n) ? 'friends.removed' : 'friends.added'), 'success');
  return !ids.includes(n);
},
_friendBtnHtml(id) {
  return `<button class="profile-popup-action-btn profile-friend-btn" data-friend-uid="${Number(id)}">${this._friendsIs(id) ? '★ ' + t('friends.remove') : '☆ ' + t('friends.add')}</button>`;
},
_friendBtnBind(popup) {
  const btn = popup.querySelector('.profile-friend-btn');
  btn?.addEventListener('click', () => { const on = this._friendsToggle(btn.dataset.friendUid); btn.textContent = on ? '★ ' + t('friends.remove') : '☆ ' + t('friends.add'); });
},
_friendsInit() {
  const btn = document.getElementById('dm-friends-btn');
  btn?.addEventListener('click', (e) => { e.stopPropagation(); this._friendsOpen(); });
},
_friendsOpen() {
  let modal = document.getElementById('friends-modal');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'friends-modal';
    modal.className = 'modal-overlay friends-modal';
    modal.innerHTML = `<div class="modal friends-modal-box" role="dialog" aria-modal="true" aria-labelledby="friends-title"><div class="friends-head"><h3 id="friends-title">👥 ${t('friends.title')}</h3><button type="button" class="btn-icon friends-close" aria-label="${t('friends.close')}">✕</button></div><form class="friends-find"><input type="text" class="settings-text-input friends-find-input" maxlength="64" placeholder="${t('friends.find_placeholder')}" aria-label="${t('friends.find_placeholder')}"><button type="submit" class="btn-sm btn-accent">${t('friends.message')}</button></form><small class="settings-hint friends-find-hint">${t('friends.find_hint')}</small><div class="friends-list" role="list"></div></div>`;
    document.body.appendChild(modal);
    const close = () => { modal.style.display = 'none'; };
    modal.addEventListener('click', e => { if (e.target === modal) close(); });
    modal.querySelector('.friends-close').addEventListener('click', close);
    modal.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
    modal.querySelector('.friends-find').addEventListener('submit', (e) => {
      e.preventDefault();
      const input = modal.querySelector('.friends-find-input'), name = input.value.trim();
      if (!name) return;
      this.socket.emit('find-user', { name }, (u) => {
        if (u?.error === 'rate') return this._showToast(t('friends.slow_down'), 'error');
        if (!u) return this._showToast(t('friends.not_found', { name }), 'error');
        this.socket.emit('start-dm', { targetUserId: u.id });
        this._showToast(t('users.opening_dm', { name: u.displayName }), 'info');
        input.value = '';
        close();
      });
    });
  }
  modal.style.display = 'flex';
  this._friendsRender();
  modal.querySelector('.friends-find-input').focus();
},
_friendsRender() {
  const list = document.querySelector('#friends-modal .friends-list');
  if (!list) return;
  const ids = this._friendsIds(), known = new Map((this._lastOnlineUsers || []).map(u => [u.id, u]));
  this._friendsNames = this._friendsNames || {};
  list.innerHTML = ids.length ? '' : `<p class="muted-text friends-empty">${t('friends.empty')}</p>`;
  ids.map(id => ({ id, u: known.get(id) })).sort((a, b) => Number(b.u?.online !== false && !!b.u) - Number(a.u?.online !== false && !!a.u)).forEach(({ id, u }) => {
    const name = u ? (this._getNickname?.(id, u.displayName || u.username) || u.displayName || u.username) : (this._friendsNames[id] || `#${id}`);
    const online = !!u && u.online !== false;
    const row = document.createElement('div');
    row.className = 'friends-row';
    row.setAttribute('role', 'listitem');
    row.innerHTML = `<span class="friends-dot ${online ? 'on' : 'off'}" aria-hidden="true"></span><span class="friends-name"></span><span class="friends-state">${online ? t('friends.online') : t('friends.offline')}</span><button type="button" class="btn-sm friends-dm">💬</button><button type="button" class="btn-sm friends-remove" aria-label="${t('friends.remove')}">✕</button>`;
    row.querySelector('.friends-name').textContent = name;
    row.querySelector('.friends-dm').title = t('friends.message');
    row.querySelector('.friends-dm').addEventListener('click', () => { this.socket.emit('start-dm', { targetUserId: id }); document.getElementById('friends-modal').style.display = 'none'; });
    row.querySelector('.friends-name').addEventListener('click', () => this.socket.emit('get-user-profile', { userId: id }, (p) => { if (p && !p.error) this._showProfilePopup(p); }));
    row.querySelector('.friends-remove').addEventListener('click', () => this._friendsToggle(id));
    list.appendChild(row);
    if (!u && !this._friendsNames[id]) this.socket.emit('get-user-profile', { userId: id }, (p) => { if (p && !p.error) { this._friendsNames[id] = p.displayName || p.display_name || p.username; row.querySelector('.friends-name').textContent = this._friendsNames[id]; } });
  });
},
};
