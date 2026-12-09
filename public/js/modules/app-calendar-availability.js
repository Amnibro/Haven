const HOUR = 3600000;
export default {
_availWeekStart(base = new Date()) {
  const d = new Date(base.getFullYear(), base.getMonth(), base.getDate());
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d;
},
_availSlot(day, hour) {
  return Math.floor(new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour).getTime() / HOUR);
},
_availToggle(root) {
  const panel = root.querySelector('.cal-avail');
  if (!panel) return;
  const show = panel.hidden;
  panel.hidden = !show;
  root.querySelector('[data-cal="avail"]')?.setAttribute('aria-pressed', show ? 'true' : 'false');
  if (!show) return;
  if (!this._avail || this._avail.code !== this.currentChannel) this._avail = { code: this.currentChannel, week: this._availWeekStart(), slots: new Map() };
  this._availLoad();
},
_availLoad() {
  const st = this._avail;
  if (!st) return;
  const days = [...Array(7)].map((_, i) => new Date(st.week.getFullYear(), st.week.getMonth(), st.week.getDate() + i));
  const from = this._availSlot(days[0], 0), to = this._availSlot(new Date(days[6].getFullYear(), days[6].getMonth(), days[6].getDate() + 1), 0);
  this.socket.emit('calendar-availability', { code: st.code, from, to }, (res) => {
    if (!res || res.error) { this._showToast(res?.error || t('calendar.availability_failed'), 'error'); return; }
    st.slots = new Map();
    res.slots.forEach(r => { if (!st.slots.has(r.slot)) st.slots.set(r.slot, new Map()); st.slots.get(r.slot).set(r.userId, r.name); });
    this._availDraw();
  });
  this._availDraw();
},
_availDraw() {
  const st = this._avail, panel = document.querySelector('#cal-root .cal-avail');
  if (!st || !panel || panel.hidden) return;
  const me = this.user?.id;
  const days = [...Array(7)].map((_, i) => new Date(st.week.getFullYear(), st.week.getMonth(), st.week.getDate() + i));
  const max = Math.max(1, ...[...st.slots.values()].map(m => m.size));
  const dayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'numeric', day: 'numeric' });
  const hourFmt = new Intl.DateTimeFormat(undefined, { hour: 'numeric' });
  const head = `<div class="cal-avail-bar"><button type="button" class="btn-sm" data-avail="prev" aria-label="${this._escapeHtml(t('calendar.previous_week'))}">‹</button><strong>${this._escapeHtml(t('calendar.availability_title'))}</strong><button type="button" class="btn-sm" data-avail="next" aria-label="${this._escapeHtml(t('calendar.next_week'))}">›</button><span class="cal-spacer"></span><small class="muted-text">${this._escapeHtml(t('calendar.availability_hint'))}</small></div>`;
  const cols = `<div class="cal-avail-corner"></div>${days.map(d => `<div class="cal-avail-day">${this._escapeHtml(dayFmt.format(d))}</div>`).join('')}`;
  const rows = [...Array(24)].map((_, h) => `<div class="cal-avail-hour">${this._escapeHtml(hourFmt.format(new Date(2000, 0, 1, h)))}</div>${days.map(d => {
    const slot = this._availSlot(d, h), who = st.slots.get(slot), n = who ? who.size : 0, mine = !!who && who.has(me);
    const names = who ? [...who.values()].join(', ') : '';
    return `<button type="button" class="cal-avail-cell${mine ? ' mine' : ''}" data-slot="${slot}" style="--avail:${(n / max).toFixed(2)}" title="${this._escapeHtml(names || t('calendar.availability_nobody'))}" aria-pressed="${mine}">${n || ''}</button>`;
  }).join('')}`).join('');
  panel.innerHTML = `${head}<div class="cal-avail-grid">${cols}${rows}</div>`;
  panel.querySelector('[data-avail="prev"]').addEventListener('click', () => { st.week = new Date(st.week.getFullYear(), st.week.getMonth(), st.week.getDate() - 7); this._availLoad(); });
  panel.querySelector('[data-avail="next"]').addEventListener('click', () => { st.week = new Date(st.week.getFullYear(), st.week.getMonth(), st.week.getDate() + 7); this._availLoad(); });
  const grid = panel.querySelector('.cal-avail-grid');
  let paint = null;
  const mark = (cell) => { if (!paint || !cell || paint.cells.has(cell)) return; paint.cells.add(cell); cell.classList.toggle('mine', paint.on); };
  const finish = () => {
    if (!paint) return;
    const slots = [...paint.cells].map(c => Number(c.dataset.slot)), on = paint.on;
    paint = null;
    this.socket.emit('calendar-availability-set', { code: st.code, slots, on }, (res) => {
      if (res?.error) { this._showToast(res.error, 'error'); this._availLoad(); return; }
      slots.forEach(s => { if (!st.slots.has(s)) st.slots.set(s, new Map()); on ? st.slots.get(s).set(me, this.user.displayName || this.user.username) : st.slots.get(s).delete(me); });
      this._availDraw();
    });
  };
  grid.addEventListener('pointerdown', (e) => { const cell = e.target.closest('.cal-avail-cell'); if (!cell) return; e.preventDefault(); paint = { on: !cell.classList.contains('mine'), cells: new Set() }; mark(cell); });
  grid.addEventListener('pointerover', (e) => mark(e.target.closest('.cal-avail-cell')));
  grid.addEventListener('keydown', (e) => { const cell = e.target.closest('.cal-avail-cell'); if (cell && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); paint = { on: !cell.classList.contains('mine'), cells: new Set() }; mark(cell); finish(); } });
  document.addEventListener('pointerup', finish, { once: true });
},
_availListen() {
  this.socket.on('calendar-availability-changed', (data) => {
    const st = this._avail;
    if (!data || !st || st.code !== data.channelCode || data.userId === this.user?.id) return;
    (data.slots || []).forEach(s => { if (!st.slots.has(s)) st.slots.set(s, new Map()); data.on ? st.slots.get(s).set(data.userId, data.name) : st.slots.get(s).delete(data.userId); });
    this._availDraw();
  });
},
};
