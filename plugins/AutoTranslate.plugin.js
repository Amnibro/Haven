/**
 * @name Auto-Translate
 * @description Translates channel messages into your base language using the server translator, with a pill toggle to view the original text.
 * @author Amnibro
 * @version 1.0.0
 */
'use strict';
class AutoTranslate {
  static get SUPPORTED() {
    return ['en', 'fr', 'de', 'es', 'pl', 'ru', 'uk', 'zh', 'pt', 'fa', 'ja', 'ko'];
  }
  static get LABELS() {
    return {
      en: { from: 'Translated from', orig: 'Show original', showingOrig: 'Original', showTrans: 'Show translation' },
      pt: { from: 'Traduzido de', orig: 'Mostrar original', showingOrig: 'Original', showTrans: 'Mostrar tradução' },
      es: { from: 'Traducido de', orig: 'Mostrar original', showingOrig: 'Original', showTrans: 'Mostrar traducción' },
      fr: { from: 'Traduit de', orig: 'Afficher l’original', showingOrig: 'Original', showTrans: 'Afficher la traduction' },
      de: { from: 'Übersetzt aus', orig: 'Original anzeigen', showingOrig: 'Original', showTrans: 'Übersetzung anzeigen' },
      pl: { from: 'Przetłumaczono z', orig: 'Pokaż oryginał', showingOrig: 'Oryginał', showTrans: 'Pokaż tłumaczenie' },
      ru: { from: 'Переведено с', orig: 'Показать оригинал', showingOrig: 'Оригинал', showTrans: 'Показать перевод' },
      uk: { from: 'Перекладено з', orig: 'Показати оригінал', showingOrig: 'Оригінал', showTrans: 'Показати переклад' },
      zh: { from: '翻译自', orig: '显示原文', showingOrig: '原文', showTrans: '显示翻译' },
      fa: { from: 'ترجمه‌شده از', orig: 'نمایش متن اصلی', showingOrig: 'متن اصلی', showTrans: 'نمایش ترجمه' },
      ja: { from: '翻訳元:', orig: '原文を表示', showingOrig: '原文', showTrans: '翻訳を表示' },
      ko: { from: '번역됨:', orig: '원문 보기', showingOrig: '원문', showTrans: '번역 보기' },
    };
  }
  static get DEFAULT_SETTINGS() {
    return { enabled: true, targetLang: 'auto', showOriginalByDefault: false };
  }
  constructor() {
    this._settings = { ...AutoTranslate.DEFAULT_SETTINGS };
    this._states = new WeakMap();
    this._tracked = new Set();
    this._queried = new Map();
    this._pending = new Set();
    this._queueIds = new Set();
    this._batchTimer = null;
    this._retryTimer = null;
    this._observer = null;
    this._socket = null;
    this._serverEnabled = false;
    this._active = false;
    this._onTranslated = d => this._handleSocketTranslated(d);
    this._onEdited = d => this._handleSocketEdited(d);
    this._onSettingChanged = d => this._handleSettingChanged(d);
    this._onLocaleChanged = () => this._resetAndScan();
  }
  _loadSettings() {
    if (typeof HavenApi === 'undefined' || !HavenApi.Data) return;
    try {
      const saved = HavenApi.Data.load('AutoTranslate', 'settings', null);
      if (saved && typeof saved === 'object') this._settings = { ...AutoTranslate.DEFAULT_SETTINGS, ...saved };
    } catch {}
  }
  _saveSettings() {
    if (typeof HavenApi === 'undefined' || !HavenApi.Data) return;
    try {
      HavenApi.Data.save('AutoTranslate', 'settings', this._settings);
    } catch {}
  }
  _token() {
    return typeof localStorage !== 'undefined' ? (localStorage.getItem('haven_token') || '') : '';
  }
  _normLang(raw) {
    return String(raw || '').trim().toLowerCase().split(/[-_]/)[0].replace(/[^a-z]/g, '');
  }
  _targetLang() {
    const pick = this._normLang(this._settings.targetLang);
    if (pick && pick !== 'auto' && AutoTranslate.SUPPORTED.includes(pick)) return pick;
    const stored = typeof localStorage !== 'undefined' ? this._normLang(localStorage.getItem('haven_locale')) : '';
    if (AutoTranslate.SUPPORTED.includes(stored)) return stored;
    const pref = typeof window !== 'undefined' ? this._normLang(window.i18n?.preference) : '';
    const i18nLoc = typeof window !== 'undefined' ? this._normLang(window.i18n?.locale) : '';
    if (pref && pref !== 'auto' && AutoTranslate.SUPPORTED.includes(i18nLoc)) return i18nLoc;
    const langs = typeof navigator !== 'undefined' ? (Array.isArray(navigator.languages) && navigator.languages.length ? navigator.languages : [navigator.language]) : [];
    for (const raw of langs) {
      const code = this._normLang(raw);
      if (AutoTranslate.SUPPORTED.includes(code)) return code;
    }
    return AutoTranslate.SUPPORTED.includes(i18nLoc) ? i18nLoc : 'en';
  }
  _langName(code, viewerLang) {
    const c = this._normLang(code);
    if (!c) return '';
    try {
      const dn = new Intl.DisplayNames([viewerLang || 'en'], { type: 'language' });
      return dn.of(c) || c.toUpperCase();
    } catch {
      return c.toUpperCase();
    }
  }
  _escape(s) {
    return String(s || '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  }
  _format(text) {
    return typeof window !== 'undefined' && typeof window.app?._formatContent === 'function' ? window.app._formatContent(text) : this._escape(text).replace(/\n/g, '<br>');
  }
  _currentChannelCode() {
    const code = typeof window !== 'undefined' ? window.app?.currentChannel : '';
    return typeof code === 'string' ? code : '';
  }
  _isEligibleChannel(code) {
    if (!code || typeof window === 'undefined') return false;
    const ch = Array.isArray(window.app?.channels) ? window.app.channels.find(c => c.code === code) : null;
    return !(ch && (ch.is_dm || ch.encrypted));
  }
  _injectStyles() {
    const css = `.at-toggle-row{margin-top:4px;display:flex;align-items:center;gap:7px;font-size:11px;line-height:1.3}.at-toggle-btn{appearance:none;background:transparent;border:1px solid var(--border-color,rgba(255,255,255,.17));color:var(--text-muted,#9aa0a6);border-radius:999px;padding:2px 8px;font-size:11px;cursor:pointer;display:inline-flex;align-items:center;gap:4px;transition:background .15s,color .15s,border-color .15s}.at-toggle-btn:hover{background:rgba(255,255,255,.07);color:var(--text-primary,#fff);border-color:var(--accent,#5865f2)}.at-toggle-btn[aria-pressed="true"]{color:var(--accent,#8ea1e1)}.at-header-btn{background:transparent;border:1px solid var(--border-color,rgba(255,255,255,.18));color:var(--text-primary,#fff);border-radius:8px;padding:4px 8px;font-size:12px;cursor:pointer;margin-left:7px}.at-header-btn:hover{background:rgba(255,255,255,.08)}.at-modal-backdrop{position:fixed;inset:0;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;z-index:9999}.at-modal{background:var(--bg-secondary,#1e1f22);color:var(--text-primary,#fff);border:1px solid var(--border-color,rgba(255,255,255,.15));border-radius:12px;padding:18px;width:min(370px,92vw);box-shadow:0 12px 32px rgba(0,0,0,.45)}.at-modal h3{margin:0 0 12px;font-size:15px}.at-field{display:flex;align-items:center;justify-content:space-between;gap:10px;margin:10px 0;font-size:13px}.at-field select{background:var(--bg-tertiary,#2b2d31);color:var(--text-primary,#fff);border:1px solid var(--border-color,rgba(255,255,255,.18));border-radius:7px;padding:4px 8px}.at-modal-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:17px}.at-btn{padding:7px 12px;border-radius:7px;border:1px solid var(--border-color,rgba(255,255,255,.2));background:transparent;color:var(--text-primary,#fff);cursor:pointer;font-size:12px}.at-btn-primary{background:var(--accent,#5865f2);border-color:transparent;color:#fff}`;
    typeof HavenApi !== 'undefined' && HavenApi.DOM ? HavenApi.DOM.addStyle('AutoTranslate', css) : (typeof document !== 'undefined' && (() => {
      document.getElementById('haven-plugin-style-AutoTranslate')?.remove();
      const el = document.createElement('style');
      el.id = 'haven-plugin-style-AutoTranslate';
      el.textContent = css;
      document.head.appendChild(el);
    })());
  }
  _removeStyles() {
    typeof HavenApi !== 'undefined' && HavenApi.DOM ? HavenApi.DOM.removeStyle('AutoTranslate') : (typeof document !== 'undefined' && document.getElementById('haven-plugin-style-AutoTranslate')?.remove());
  }
  _mountHeaderButton() {
    if (typeof document === 'undefined') return;
    document.getElementById('at-settings-launcher')?.remove();
    if (!this._serverEnabled) return;
    const header = document.querySelector('#header-actions-box, .header-right, .top-bar-right, #app-header');
    if (!header) return;
    const btn = document.createElement('button');
    btn.id = 'at-settings-launcher';
    btn.type = 'button';
    btn.className = 'at-header-btn';
    btn.title = 'Auto-Translate Settings';
    btn.textContent = '🌐 Translate';
    btn.addEventListener('click', () => this.openSettingsModal());
    header.appendChild(btn);
  }
  openSettingsModal() {
    if (typeof document === 'undefined') return;
    document.getElementById('at-config-modal')?.remove();
    const target = this._targetLang();
    const options = [`<option value="auto"${this._settings.targetLang === 'auto' ? ' selected' : ''}>Auto (${this._escape(this._langName(target, target))})</option>`]
      .concat(AutoTranslate.SUPPORTED.map(c => `<option value="${c}"${this._settings.targetLang === c ? ' selected' : ''}>${this._escape(this._langName(c, c))}</option>`)).join('');
    const backdrop = document.createElement('div');
    backdrop.id = 'at-config-modal';
    backdrop.className = 'at-modal-backdrop';
    backdrop.innerHTML = `<div class="at-modal" role="dialog" aria-label="Auto-Translate Settings"><h3>🌐 Auto-Translate</h3><div class="at-field"><span>Server translator</span><strong>${this._serverEnabled ? 'Enabled' : 'Disabled'}</strong></div><label class="at-field"><span>Translate messages for me</span><input type="checkbox" id="at-opt-enabled"${this._settings.enabled ? ' checked' : ''}></label><label class="at-field"><span>Display language</span><select id="at-opt-lang">${options}</select></label><label class="at-field"><span>Show original by default</span><input type="checkbox" id="at-opt-orig"${this._settings.showOriginalByDefault ? ' checked' : ''}></label><div class="at-modal-actions"><button type="button" class="at-btn" id="at-opt-cancel">Cancel</button><button type="button" class="at-btn at-btn-primary" id="at-opt-save">Save</button></div></div>`;
    backdrop.addEventListener('click', e => e.target === backdrop && backdrop.remove());
    backdrop.querySelector('#at-opt-cancel').addEventListener('click', () => backdrop.remove());
    backdrop.querySelector('#at-opt-save').addEventListener('click', () => {
      this._settings = {
        enabled: !!backdrop.querySelector('#at-opt-enabled').checked,
        targetLang: backdrop.querySelector('#at-opt-lang').value || 'auto',
        showOriginalByDefault: !!backdrop.querySelector('#at-opt-orig').checked,
      };
      this._saveSettings();
      backdrop.remove();
      this._refreshStatus().then(() => this._resetAndScan());
    });
    document.body.appendChild(backdrop);
  }
  async _refreshStatus() {
    const token = this._token();
    if (!token || typeof fetch === 'undefined') {
      this._serverEnabled = false;
      return;
    }
    try {
      const r = await fetch('/api/translate/status', { headers: { Authorization: `Bearer ${token}` } });
      if (!r.ok) {
        this._serverEnabled = false;
        return;
      }
      const d = await r.json();
      this._serverEnabled = !!d?.enabled;
    } catch {
      this._serverEnabled = false;
    }
    this._mountHeaderButton();
  }
  _contentEl(msgEl) {
    return msgEl.querySelector('.message-content, .thread-msg-content');
  }
  _captureTags(contentEl) {
    const lead = [];
    const trail = [];
    contentEl.querySelectorAll(':scope > .pinned-tag, :scope > .archived-tag, :scope > .ephemeral-tag').forEach(n => lead.push(n.cloneNode(true)));
    contentEl.querySelectorAll(':scope > .edited-tag, :scope > .silent-tag').forEach(n => trail.push(n.cloneNode(true)));
    return { lead, trail };
  }
  _renderState(msgEl, state) {
    const contentEl = this._contentEl(msgEl);
    if (!contentEl) return;
    if (state.showOriginal) {
      contentEl.innerHTML = state.origHtml;
    } else {
      const tags = this._captureTags(contentEl);
      contentEl.innerHTML = this._format(state.translated);
      tags.lead.reverse().forEach(n => contentEl.insertBefore(n, contentEl.firstChild));
      tags.trail.forEach(n => contentEl.appendChild(n));
    }
    const labels = AutoTranslate.LABELS[state.targetLang] || AutoTranslate.LABELS.en;
    const srcName = this._langName(state.sourceLang, state.targetLang);
    let row = msgEl.querySelector(':scope .at-toggle-row');
    if (!row) {
      row = document.createElement('div');
      row.className = 'at-toggle-row';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'at-toggle-btn';
      btn.addEventListener('click', e => {
        e.stopPropagation();
        const cur = this._states.get(msgEl);
        if (!cur) return;
        cur.showOriginal = !cur.showOriginal;
        this._renderState(msgEl, cur);
      });
      row.appendChild(btn);
      contentEl.insertAdjacentElement('afterend', row);
    }
    const btn = row.querySelector('.at-toggle-btn');
    btn.setAttribute('aria-pressed', state.showOriginal ? 'true' : 'false');
    btn.textContent = state.showOriginal ? `🌐 ${labels.showingOrig} (${srcName}) · ${labels.showTrans}` : `🌐 ${labels.from} ${srcName} · ${labels.orig}`;
  }
  _restoreEl(msgEl) {
    const state = this._states.get(msgEl);
    const contentEl = this._contentEl(msgEl);
    if (state && contentEl && msgEl.dataset.rawContent === state.raw) contentEl.innerHTML = state.origHtml;
    msgEl.querySelectorAll('.at-toggle-row').forEach(n => n.remove());
    this._states.delete(msgEl);
    this._tracked.delete(msgEl);
  }
  _restoreAll() {
    for (const el of [...this._tracked]) this._restoreEl(el);
    if (typeof document !== 'undefined') document.querySelectorAll('.at-toggle-row').forEach(n => n.remove());
    this._queried.clear();
    this._pending.clear();
    this._queueIds.clear();
  }
  _applyTranslation(msgId, targetLang, data) {
    if (typeof document === 'undefined' || !data) return;
    if (data.same || !data.translated) return;
    document.querySelectorAll(`[data-msg-id="${msgId}"]`).forEach(msgEl => {
      if (['welcome', 'notice', 'missed_call'].includes(msgEl.dataset.type)) return;
      const contentEl = this._contentEl(msgEl);
      if (!contentEl) return;
      const raw = msgEl.dataset.rawContent || '';
      const existing = this._states.get(msgEl);
      const origHtml = existing && existing.raw === raw ? existing.origHtml : contentEl.innerHTML;
      const state = {
        raw,
        origHtml,
        translated: data.translated,
        sourceLang: data.sourceLang || '',
        targetLang,
        contentHash: data.contentHash || '',
        showOriginal: existing && existing.raw === raw ? existing.showOriginal : !!this._settings.showOriginalByDefault,
      };
      this._states.set(msgEl, state);
      this._tracked.add(msgEl);
      this._renderState(msgEl, state);
    });
  }
  _scanDom() {
    if (!this._active || !this._serverEnabled || !this._settings.enabled || typeof document === 'undefined') return;
    const code = this._currentChannelCode();
    if (!this._isEligibleChannel(code)) return;
    const targetLang = this._targetLang();
    document.querySelectorAll('#messages [data-msg-id], #thread-messages [data-msg-id], .thread-messages [data-msg-id]').forEach(msgEl => {
      if (['welcome', 'notice', 'missed_call'].includes(msgEl.dataset.type)) return;
      const id = parseInt(msgEl.dataset.msgId, 10);
      if (!Number.isInteger(id) || id <= 0) return;
      const raw = msgEl.dataset.rawContent || '';
      if (!raw.trim()) return;
      const existing = this._states.get(msgEl);
      if (existing && existing.raw !== raw) {
        this._states.delete(msgEl);
        msgEl.querySelectorAll('.at-toggle-row').forEach(n => n.remove());
        this._queried.delete(id);
      }
      const key = `${code}:${id}:${targetLang}:${raw.length}`;
      if (this._queried.get(id) === key || this._pending.has(id)) return;
      this._queried.set(id, key);
      this._queueIds.add(id);
    });
    if (this._queueIds.size && !this._batchTimer) this._batchTimer = setTimeout(() => this._flushBatch(), 170);
  }
  async _flushBatch() {
    this._batchTimer = null;
    if (!this._active || !this._serverEnabled || !this._settings.enabled || !this._queueIds.size) return;
    const code = this._currentChannelCode();
    const token = this._token();
    const targetLang = this._targetLang();
    if (!token || !this._isEligibleChannel(code)) {
      this._queueIds.clear();
      return;
    }
    const batch = [...this._queueIds].slice(0, 47);
    batch.forEach(id => this._queueIds.delete(id));
    if (this._queueIds.size && !this._batchTimer) this._batchTimer = setTimeout(() => this._flushBatch(), 170);
    try {
      const r = await fetch('/api/translate/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ channelCode: code, messageIds: batch, targetLang }),
      });
      if (r.status === 404) {
        this._serverEnabled = false;
        return;
      }
      if (!r.ok) return;
      const d = await r.json();
      if (d?.translations) Object.entries(d.translations).forEach(([id, entry]) => this._applyTranslation(id, d.targetLang || targetLang, entry));
      if (Array.isArray(d?.pending) && d.pending.length) {
        d.pending.forEach(id => this._pending.add(Number(id)));
        this._scheduleRetry();
      }
    } catch {}
  }
  _scheduleRetry() {
    if (this._retryTimer || !this._active) return;
    this._retryTimer = setTimeout(() => {
      this._retryTimer = null;
      if (!this._pending.size || !this._active) return;
      for (const id of [...this._pending]) {
        this._pending.delete(id);
        this._queried.delete(id);
        this._queueIds.add(id);
      }
      this._flushBatch();
    }, 7000);
  }
  _handleSocketTranslated(d) {
    if (!this._active || !this._settings.enabled || !d || d.channelCode !== this._currentChannelCode()) return;
    const targetLang = this._targetLang();
    if (d.targetLang !== targetLang) return;
    this._pending.delete(Number(d.messageId));
    this._applyTranslation(d.messageId, targetLang, d);
  }
  _handleSocketEdited(d) {
    if (!this._active || !d || d.channelCode !== this._currentChannelCode()) return;
    const id = parseInt(d.messageId, 10);
    if (!Number.isInteger(id)) return;
    this._queried.delete(id);
    this._pending.delete(id);
    document.querySelectorAll(`[data-msg-id="${id}"]`).forEach(el => {
      this._states.delete(el);
      el.querySelectorAll('.at-toggle-row').forEach(n => n.remove());
    });
    setTimeout(() => this._scanDom(), 120);
  }
  _handleSettingChanged(d) {
    if (!d || !String(d.key || '').startsWith('auto_translate_')) return;
    this._refreshStatus().then(() => this._resetAndScan());
  }
  _resetAndScan() {
    this._restoreAll();
    if (this._active && this._serverEnabled && this._settings.enabled) this._scanDom();
  }
  _bindSocket() {
    const s = typeof window !== 'undefined' ? window.app?.socket : null;
    if (!s || s === this._socket) return;
    this._unbindSocket();
    this._socket = s;
    s.on('message-translated', this._onTranslated);
    s.on('message-edited', this._onEdited);
    s.on('server-setting-changed', this._onSettingChanged);
  }
  _unbindSocket() {
    if (!this._socket) return;
    this._socket.off?.('message-translated', this._onTranslated);
    this._socket.off?.('message-edited', this._onEdited);
    this._socket.off?.('server-setting-changed', this._onSettingChanged);
    this._socket = null;
  }
  _startObserver() {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return;
    this._observer?.disconnect();
    const root = document.getElementById('app') || document.body;
    if (!root) return;
    this._observer = new MutationObserver(() => {
      this._bindSocket();
      this._scanDom();
    });
    this._observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-raw-content'] });
  }
  start() {
    this._active = true;
    this._loadSettings();
    this._injectStyles();
    this._mountHeaderButton();
    this._bindSocket();
    this._startObserver();
    if (typeof document !== 'undefined') document.addEventListener('haven:localechange', this._onLocaleChanged);
    this._refreshStatus().then(() => this._scanDom());
  }
  stop() {
    this._active = false;
    clearTimeout(this._batchTimer);
    clearTimeout(this._retryTimer);
    this._batchTimer = null;
    this._retryTimer = null;
    this._observer?.disconnect();
    this._observer = null;
    this._unbindSocket();
    if (typeof document !== 'undefined') document.removeEventListener('haven:localechange', this._onLocaleChanged);
    if (typeof document !== 'undefined') {
      document.getElementById('at-settings-launcher')?.remove();
      document.getElementById('at-config-modal')?.remove();
    }
    this._restoreAll();
    this._removeStyles();
  }
}
if (typeof module !== 'undefined') module.exports = AutoTranslate;
if (typeof _win !== 'undefined') _win.AutoTranslate = AutoTranslate;
