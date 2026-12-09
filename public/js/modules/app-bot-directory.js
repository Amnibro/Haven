export default {
_botDirInit() {
  document.getElementById('bots-btn')?.addEventListener('click', () => this._botDirOpen());
},
async _botDirOpen() {
  let rows = [];
  try { const res = await fetch('/api/bot-commands', { headers: { Authorization: `Bearer ${this.token}` } }); rows = res.ok ? (await res.json()).commands || [] : []; } catch { rows = []; }
  const bots = new Map();
  rows.forEach(r => {
    const key = `${r.bot_name}|${r.channel_code}`;
    if (!bots.has(key)) bots.set(key, { name: r.bot_name, avatar: r.bot_avatar, channel: r.channel_name, code: r.channel_code, cmds: [] });
    bots.get(key).cmds.push(r);
  });
  const list = [...bots.values()].sort((a, b) => a.name.localeCompare(b.name));
  const body = list.length ? list.map(b => `<div class="botdir-row"><div class="botdir-head">${b.avatar ? `<img class="botdir-avatar" src="${this._escapeHtml(b.avatar)}" alt="">` : '<span class="botdir-avatar">🤖</span>'}<strong>${this._escapeHtml(b.name)}</strong>${b.code ? `<button type="button" class="btn-sm botdir-go" data-code="${this._escapeHtml(b.code)}">#${this._escapeHtml(b.channel || '')}</button>` : ''}</div>
    <ul class="botdir-cmds">${b.cmds.map(c => `<li><code>${c.conversational ? this._escapeHtml(c.command) : '/' + this._escapeHtml(c.command)}</code> ${this._escapeHtml(c.description || '')}${c.conversational ? ` <span class="muted-text">${t('bots.conversational')}</span>` : ''}</li>`).join('')}</ul></div>`).join('') : `<p class="muted-text">${t('bots.empty')}</p>`;
  const modal = this._reportsModal('botdir-modal', `🤖 ${t('bots.title')}`, `<p class="settings-hint">${t('bots.hint')}</p><div class="botdir-list">${body}</div><h4 class="botdir-sub">🛒 ${t('bots.catalog')}</h4><div id="botdir-catalog" class="botdir-list"><p class="muted-text">${t('reports.loading')}</p></div>`);
  this._botDirCatalog(modal);
  modal.querySelectorAll('.botdir-go').forEach(b => b.addEventListener('click', () => { modal.style.display = 'none'; this.switchChannel(b.dataset.code); }));
},
_botDirCatalog(modal) {
  this.socket.emit('bot-catalog', {}, (res = {}) => {
    const box = modal.querySelector('#botdir-catalog');
    if (!box) return;
    const code = this.currentChannel;
    const edit = res.canEdit ? `<div class="botdir-url"><input type="text" id="botdir-catalog-url" class="settings-text-input" placeholder="https://example.com/haven-bots.json" value="${this._escapeHtml(res.url || '')}"><button type="button" class="btn-sm" id="botdir-catalog-save">${t('modals.ferry.save')}</button></div><small class="settings-hint">${t('bots.catalog_hint')}</small>` : '';
    const items = (res.bots || []).map(b => `<div class="botdir-row"><div class="botdir-head">${b.avatar ? `<img class="botdir-avatar" src="${this._escapeHtml(b.avatar)}" alt="">` : '<span class="botdir-avatar">🤖</span>'}<strong>${this._escapeHtml(b.name)}</strong>${b.homepage ? `<a href="${this._escapeHtml(b.homepage)}" target="_blank" rel="noopener noreferrer">↗</a>` : ''}${res.canInstall && code ? `<button type="button" class="btn-sm btn-accent botdir-add" data-name="${this._escapeHtml(b.name)}">${t('bots.add_here')}</button>` : ''}</div>${b.description ? `<div class="muted-text">${this._escapeHtml(b.description)}</div>` : ''}<ul class="botdir-cmds">${b.commands.map(c => `<li><code>${c.conversational ? '' : '/'}${this._escapeHtml(c.command)}</code> ${this._escapeHtml(c.description)}</li>`).join('')}</ul></div>`).join('');
    box.innerHTML = (res.error ? `<p class="muted-text">${t('bots.catalog_error')}</p>` : items || `<p class="muted-text">${res.url ? t('bots.catalog_empty') : t('bots.catalog_none')}</p>`) + edit;
    box.querySelector('#botdir-catalog-save')?.addEventListener('click', () => this.socket.emit('set-bot-catalog-url', { url: box.querySelector('#botdir-catalog-url').value }, r => r?.error ? this._showToast(r.error, 'error') : this._botDirCatalog(modal)));
    box.querySelectorAll('.botdir-add').forEach(btn => btn.addEventListener('click', () => {
      btn.disabled = true;
      this.socket.emit('bot-catalog-install', { name: btn.dataset.name, channelCode: code }, r => {
        if (r?.error) { btn.disabled = false; return this._showToast(r.error, 'error'); }
        this._showToast(t('bots.added'), 'success');
        if (r.token) this._showPromptModal?.(t('bots.token_title'), t('bots.token_hint'), r.token);
      });
    }));
  });
},
};
