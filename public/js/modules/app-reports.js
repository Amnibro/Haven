const CATS = ['harassment', 'hate', 'spam', 'sexual', 'violence', 'other'];
const catLabel = (c) => ({ harassment: t('reports.cat_harassment'), hate: t('reports.cat_hate'), spam: t('reports.cat_spam'), sexual: t('reports.cat_sexual'), violence: t('reports.cat_violence'), other: t('reports.cat_other') })[c] || c;
const tabLabel = (s) => ({ open: t('reports.tab_open'), resolved: t('reports.tab_resolved'), dismissed: t('reports.tab_dismissed') })[s];
export default {
_reportsInit() {
  this._reportsOpenCount = 0;
  document.getElementById('reports-btn')?.addEventListener('click', () => this._reportsOpen());
  this.socket.on('reports-changed', ({ open, staff }) => {
    this._reportsOpenCount = Number(open) || 0;
    const btn = document.getElementById('reports-btn'), n = document.getElementById('reports-btn-count');
    if (btn) btn.style.display = staff ? '' : 'none';
    if (n) { n.textContent = this._reportsOpenCount > 99 ? '99+' : String(this._reportsOpenCount); n.style.display = this._reportsOpenCount ? '' : 'none'; }
    if (document.getElementById('reports-modal')?.style.display === 'flex') this._reportsLoad();
  });
},
_reportsModal(id, title, body) {
  let modal = document.getElementById(id);
  if (!modal) {
    modal = document.createElement('div');
    modal.id = id;
    modal.className = 'modal-overlay reports-modal';
    document.body.appendChild(modal);
    modal.addEventListener('click', e => { if (e.target === modal || e.target.closest('.reports-close')) modal.style.display = 'none'; });
  }
  modal.innerHTML = `<div class="modal reports-modal-box" role="dialog" aria-modal="true"><div class="reports-head"><h3>${title}</h3><button type="button" class="btn-icon reports-close" aria-label="${t('reports.close')}">✕</button></div>${body}</div>`;
  modal.style.display = 'flex';
  return modal;
},
_reportsPolicyHtml(text) {
  return text ? `<details class="reports-policy"><summary>📜 ${t('reports.policy_title')}</summary><div class="reports-policy-text">${this._escapeHtml(text).replace(/\n/g, '<br>')}</div></details>` : '';
},
_reportMessage(msgId) {
  const id = parseInt(msgId, 10);
  if (!id) return;
  this.socket.emit('get-community-policy', {}, ({ text } = {}) => {
    const modal = this._reportsModal('report-modal', `⚑ ${t('reports.report_title')}`, `<p class="settings-hint">${t('reports.report_hint')}</p>
      <div class="reports-cats">${CATS.map((c, i) => `<label class="reports-cat"><input type="radio" name="report-cat" value="${c}"${i === 0 ? ' checked' : ''}> ${catLabel(c)}</label>`).join('')}</div>
      <textarea id="report-reason" class="settings-text-input" rows="3" maxlength="1000" placeholder="${t('reports.reason_placeholder')}"></textarea>
      ${this._reportsPolicyHtml(text)}
      <div class="reports-actions"><button type="button" class="btn-sm reports-close">${t('reports.cancel')}</button><button type="button" class="btn-sm btn-accent" id="report-send">${t('reports.send')}</button></div>`);
    modal.querySelector('#report-send').addEventListener('click', e => {
      const btn = e.currentTarget;
      btn.disabled = true;
      this.socket.emit('report-message', { messageId: id, category: modal.querySelector('input[name="report-cat"]:checked')?.value, reason: modal.querySelector('#report-reason').value }, res => {
        res?.error ? (this._showToast(res.error, 'error'), btn.disabled = false) : (this._showToast(t('reports.sent'), 'success'), modal.style.display = 'none');
      });
    });
  });
},
_reportsOpen(status = 'open') {
  this._reportsStatus = status;
  this._reportsModal('reports-modal', `🚩 ${t('reports.queue_title')}`, `<div class="reports-tabs">${['open', 'resolved', 'dismissed'].map(s => `<button type="button" class="btn-sm reports-tab${s === status ? ' active' : ''}" data-status="${s}">${tabLabel(s)}</button>`).join('')}</div><div id="reports-list" class="reports-list"><p class="muted-text">${t('reports.loading')}</p></div><div id="reports-policy-edit"></div>`);
  document.querySelectorAll('#reports-modal .reports-tab').forEach(b => b.addEventListener('click', () => this._reportsOpen(b.dataset.status)));
  this._reportsLoad();
},
_reportsLoad() {
  const list = document.getElementById('reports-list');
  if (!list) return;
  this.socket.emit('get-reports', { status: this._reportsStatus || 'open' }, res => {
    if (res?.error) { list.innerHTML = `<p class="muted-text">${this._escapeHtml(res.error)}</p>`; return; }
    const rows = res?.reports || [];
    list.innerHTML = rows.length ? rows.map(r => `<div class="report-row" data-id="${r.id}">
      <div class="report-meta"><span class="report-cat">${catLabel(r.category)}</span> · #${this._escapeHtml(r.channel_name || '')} · ${t('reports.by', { reporter: this._escapeHtml(r.reporter_name || '?'), author: this._escapeHtml(r.author_name || t('reports.unknown_author')) })} · <time>${this._escapeHtml(new Date(r.created_at.replace(' ', 'T') + 'Z').toLocaleString())}</time></div>
      ${r.reason ? `<div class="report-reason">${this._escapeHtml(r.reason)}</div>` : ''}
      <blockquote class="report-snapshot">${this._escapeHtml(r.snapshot || '').slice(0, 700) || '—'}</blockquote>
      <div class="report-actions">${r.message_exists ? `<button type="button" class="btn-sm" data-act="jump" data-code="${this._escapeHtml(r.channel_code)}" data-msg="${r.message_id}">${t('reports.jump')}</button>` : `<span class="muted-text">${t('reports.message_gone')}</span>`}
      ${r.status === 'open' ? `<button type="button" class="btn-sm btn-accent" data-act="resolved">${t('reports.resolve')}</button><button type="button" class="btn-sm" data-act="dismissed">${t('reports.dismiss')}</button>` : `<span class="muted-text">${t('reports.handled_by', { name: this._escapeHtml(r.handler_name || '?') })}</span><button type="button" class="btn-sm" data-act="open">${t('reports.reopen')}</button>`}</div></div>`).join('') : `<p class="muted-text">${t('reports.empty')}</p>`;
    list.querySelectorAll('[data-act]').forEach(b => b.addEventListener('click', () => {
      const id = parseInt(b.closest('.report-row').dataset.id, 10);
      b.dataset.act === 'jump' ? (document.getElementById('reports-modal').style.display = 'none', this._searchJumpTo(b.dataset.code, parseInt(b.dataset.msg, 10))) : this.socket.emit('handle-report', { id, status: b.dataset.act }, r => r?.error ? this._showToast(r.error, 'error') : this._reportsLoad());
    }));
    if (res.canEditPolicy) this._reportsPolicyEditor();
  });
},
_reportsPolicyEditor() {
  const box = document.getElementById('reports-policy-edit');
  if (!box || box.dataset.ready) return;
  box.dataset.ready = '1';
  this.socket.emit('get-community-policy', {}, ({ text } = {}) => {
    box.innerHTML = `<details class="reports-policy"${text ? '' : ' open'}><summary>📜 ${t('reports.policy_edit')}</summary><p class="settings-hint">${t('reports.policy_hint')}</p><textarea id="community-policy-text" class="settings-text-input" rows="9" maxlength="7000">${this._escapeHtml(text || '')}</textarea><div class="reports-actions"><button type="button" class="btn-sm" id="community-policy-starter">${t('reports.policy_starter_btn')}</button><button type="button" class="btn-sm btn-accent" id="community-policy-save">${t('reports.policy_save')}</button></div></details>`;
    box.querySelector('#community-policy-starter').addEventListener('click', () => { const ta = box.querySelector('#community-policy-text'); ta.value = ta.value.trim() ? ta.value : t('reports.policy_starter'); });
    box.querySelector('#community-policy-save').addEventListener('click', () => this.socket.emit('set-community-policy', { text: box.querySelector('#community-policy-text').value }, r => this._showToast(r?.error || t('reports.policy_saved'), r?.error ? 'error' : 'success')));
  });
},
_reportsShowPolicy() {
  this.socket.emit('get-community-policy', {}, ({ text } = {}) => this._reportsModal('policy-modal', `📜 ${t('reports.policy_title')}`, text ? `<div class="reports-policy-text">${this._escapeHtml(text).replace(/\n/g, '<br>')}</div>` : `<p class="muted-text">${t('reports.policy_none')}</p>`));
},
};
