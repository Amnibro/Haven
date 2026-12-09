export default {
_emojiPackInit() {
  document.getElementById('emoji-pack-export')?.addEventListener('click', () => this._emojiPackExport());
  const input = document.getElementById('emoji-pack-input');
  document.getElementById('emoji-pack-import')?.addEventListener('click', () => input?.click());
  input?.addEventListener('change', async () => { const f = input.files[0]; input.value = ''; if (f) await this._emojiPackImport(f); });
},
async _emojiPackGet(url) {
  const res = await fetch(url, { headers: { Authorization: `Bearer ${this.token}` } });
  return res.ok ? res.json() : {};
},
async _emojiPackData(url) {
  const blob = await (await fetch(url)).blob();
  return { type: blob.type, data: await new Promise(r => { const fr = new FileReader(); fr.onload = () => r(String(fr.result).split(',')[1] || ''); fr.readAsDataURL(blob); }) };
},
async _emojiPackExport() {
  this._showToast(t('packs.working'), 'info');
  const [{ emojis = [] }, { sounds = [] }] = await Promise.all([this._emojiPackGet('/api/emojis'), this._emojiPackGet('/api/sounds')]);
  const pack = { havenPack: 1, from: location.host, made: new Date().toISOString(), emojis: [], sounds: [] };
  for (const e of emojis) pack.emojis.push({ name: e.name, ...(await this._emojiPackData(e.url).catch(() => ({}))) });
  for (const s of sounds.filter(s => String(s.url || '').startsWith('/uploads/'))) pack.sounds.push({ name: s.name, ...(await this._emojiPackData(s.url).catch(() => ({}))) });
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([JSON.stringify(pack)], { type: 'application/json' })), download: `${location.host.replace(/[^a-z0-9.-]/gi, '_')}.havenpack.json` });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 7000);
  this._showToast(t('packs.exported', { emojis: pack.emojis.length, sounds: pack.sounds.length }), 'success');
},
async _emojiPackImport(file) {
  let pack;
  try { pack = JSON.parse(await file.text()); } catch { pack = null; }
  if (!pack || pack.havenPack !== 1) return this._showToast(t('packs.bad_file'), 'error');
  const toFile = (item, fallback) => { const ext = (String(item.type || '').split('/')[1] || fallback).replace(/[^a-z0-9]/gi, '').slice(0, 7) || fallback; const bin = Uint8Array.from(atob(item.data || ''), c => c.charCodeAt(0)); return new File([bin], `${item.name}.${ext === 'mpeg' ? 'mp3' : ext}`, { type: item.type || '' }); };
  const emojis = (Array.isArray(pack.emojis) ? pack.emojis : []).filter(e => e && e.name && e.data);
  const sounds = (Array.isArray(pack.sounds) ? pack.sounds : []).filter(s => s && s.name && s.data);
  if (!await this._showConfirmModal(t('packs.confirm', { emojis: emojis.length, sounds: sounds.length, from: this._escapeHtml(String(pack.from || '?')) }), '')) return;
  let added = 0, failed = 0;
  for (let i = 0; i < emojis.length; i += 50) {
    const fd = new FormData();
    emojis.slice(i, i + 50).forEach(e => fd.append('emojis', toFile(e, 'png')));
    const res = await fetch('/api/upload-emojis', { method: 'POST', headers: { Authorization: `Bearer ${this.token}` }, body: fd }).then(r => r.json()).catch(() => ({}));
    added += (res.uploaded || []).length;
    failed += (res.errors || []).length + (res.error ? Math.min(50, emojis.length - i) : 0);
  }
  for (const s of sounds) {
    const fd = new FormData();
    fd.append('sound', toFile(s, 'mp3'));
    fd.append('name', s.name);
    const ok = await fetch('/api/upload-sound', { method: 'POST', headers: { Authorization: `Bearer ${this.token}` }, body: fd }).then(r => r.ok).catch(() => false);
    ok ? added++ : failed++;
  }
  this._showToast(t('packs.imported', { added, failed }), failed ? 'warning' : 'success');
},
};
