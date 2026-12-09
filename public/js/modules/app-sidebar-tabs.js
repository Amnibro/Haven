export default {
_sidebarTabsOn() {
  try { return localStorage.getItem('haven_sidebar_tabs') === '1'; } catch { return false; }
},
_sidebarTabsInit() {
  const strip = document.getElementById('sidebar-tabs-strip'), box = document.getElementById('sidebar-tabs-toggle');
  if (!strip) return;
  const root = document.documentElement;
  const pick = (tab) => {
    root.dataset.stab = tab;
    try { localStorage.setItem('haven_sidebar_tab', tab); } catch {}
    strip.querySelectorAll('[data-stab]').forEach(b => { const on = b.dataset.stab === tab; b.classList.toggle('active', on); b.setAttribute('aria-selected', on ? 'true' : 'false'); });
  };
  const apply = (on) => { root.classList.toggle('sidebar-tabs', on); strip.hidden = !on; if (!on) root.classList.remove('sidebar-tabs-add'); };
  let saved = 'channels';
  try { saved = localStorage.getItem('haven_sidebar_tab') === 'dms' ? 'dms' : 'channels'; } catch {}
  pick(saved);
  apply(this._sidebarTabsOn());
  strip.addEventListener('click', (e) => {
    const tab = e.target.closest('[data-stab]');
    if (tab) return pick(tab.dataset.stab);
    if (e.target.closest('.stab-add')) root.classList.toggle('sidebar-tabs-add');
  });
  if (box) {
    box.checked = this._sidebarTabsOn();
    box.addEventListener('change', () => { try { box.checked ? localStorage.setItem('haven_sidebar_tabs', '1') : localStorage.removeItem('haven_sidebar_tabs'); } catch {} apply(box.checked); });
  }
  const dots = () => {
    strip.querySelector('[data-stab="channels"] .stab-dot').hidden = !document.querySelector('#channel-list .channel-badge');
    strip.querySelector('[data-stab="dms"] .stab-dot').hidden = !document.querySelector('#dm-list .channel-badge');
  };
  const watch = new MutationObserver(() => { clearTimeout(this._stabTimer); this._stabTimer = setTimeout(dots, 150); });
  ['channel-list', 'dm-list'].forEach(id => { const el = document.getElementById(id); if (el) watch.observe(el, { childList: true, subtree: true }); });
  dots();
},
};
