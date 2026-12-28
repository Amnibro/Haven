const q = new URLSearchParams(location.search), game = q.get('game') || '', log = console.log.bind(console), load = document.getElementById('load'), files = new Map(), PREF = '/pref/Amni/Arcade/', KEY = 'haven-arcade:', GLK = 'haven-arcade-gl', NET = '/net/', FONT = 'assets/fonts/Nunito-Bold.ttf', app = () => window.HavenArcade || window.webkit?.messageHandlers?.havenArcade;
const ids = { shippy: 'flappy', pool: 'arcade-pool', minigolf: 'arcade-minigolf' };
const token = () => { let tok = new URLSearchParams(location.hash.slice(1)).get('token') || ''; try { tok ||= localStorage.getItem('haven_token') || ''; } catch {} return tok; };
const send = (g, n) => { const id = ids[g] || 'arcade-' + g, m = { type: 'game-score', game: id, score: n }, tok = g === 'shippy' ? '' : token(); try { window.HavenArcade ? window.HavenArcade.score(id, n) : window.webkit?.messageHandlers?.havenArcade ? window.webkit.messageHandlers.havenArcade.postMessage({ game: id, score: n }) : parent !== window ? parent.postMessage(m, location.origin) : window.opener ? window.opener.postMessage(m, location.origin) : tok && fetch('/api/high-scores', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok }, body: JSON.stringify({ game: id, score: n }) }).catch(() => {}); } catch {} };
console.log = (...a) => { const t = String(a[0] ?? ''), m = /^ARCADE_SCORE (\S+) (\d+)$/.exec(t), z = /^ARCADE_BUZZ (\d+)$/.exec(t); if (z) { try { navigator.vibrate?.(+z[1]); } catch {} return; } if (m) send(m[1], +m[2]); log(...a); };
let gl = q.has('gl'); try { gl ||= sessionStorage.getItem(GLK) === '1'; } catch {}
if (gl) try { Object.defineProperty(Navigator.prototype, 'gpu', { get: () => undefined, configurable: true }); } catch {}
else if (navigator.gpu) { const ra = navigator.gpu.requestAdapter.bind(navigator.gpu); let slow = false; navigator.gpu.requestAdapter = o => slow ? Promise.resolve(null) : Promise.race([ra(o).catch(() => null), new Promise(r => setTimeout(() => { slow = true; r(null); }, 4000))]); }
const enc = new TextEncoder(), dec = new TextDecoder();
try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k.startsWith(KEY)) files.set(PREF + k.slice(KEY.length), enc.encode(localStorage.getItem(k))); } } catch {}
const onsave = p => { if (p.startsWith(NET + 'ask_')) return void Promise.resolve(p.slice(NET.length + 4)).then(ask); if (p.startsWith(PREF)) try { localStorage.setItem(KEY + p.slice(PREF.length), dec.decode(files.get(p))); } catch {} };
const turn = {}, early = new Set();
const me = tok => { try { const c = JSON.parse(dec.decode(Uint8Array.from(atob(tok.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')), x => x.charCodeAt(0)))); let u = {}; try { u = JSON.parse(localStorage.getItem('haven_user')) || {}; } catch {} return { me: c.id || 0, name: (u.id === c.id && u.displayName) || c.displayName || c.username || '' }; } catch { return { me: 0, name: '' }; } };
const ask = async q => {
  const text = dec.decode(files.get(NET + 'ask_' + q) || new Uint8Array()), at = text.indexOf('\n'); files.delete(NET + 'ask_' + q);
  if (at < 0 || early.delete(q)) return;
  const n = turn[q] = (turn[q] || 0) + 1, [method, path] = text.slice(0, at).split(' '), body = text.slice(at + 1);
  if (q === 'names') return names(+method, +path, body).then(b => n === turn[q] && files.set(NET + 'tell_names', b));
  const tok = token(), stop = new AbortController(), late = setTimeout(() => stop.abort(), q === 'score' ? 17000 : 7000);
  let status = 0, reply = null;
  if (!tok && method !== 'GET') status = app() ? 426 : 401;
  else try { const r = await fetch('/api/high-scores' + (path === '/' ? '' : path), { method, cache: 'no-store', signal: stop.signal, headers: { ...(body && { 'Content-Type': 'application/json' }), ...(tok && { Authorization: 'Bearer ' + tok }) }, body: body || undefined }); reply = await r.json().catch(() => null); status = r.status; } catch {}
  clearTimeout(late);
  if (n === turn[q]) files.set(NET + 'tell_' + q, enc.encode(JSON.stringify({ status, ...me(tok), body: reply })));
};
const put = (q, text) => { files.set(NET + 'ask_' + q, enc.encode(text)); ask(q); };
addEventListener('message', e => { if (e.origin === location.origin && (e.source === window.opener || (parent !== window && e.source === parent)) && e.data?.type === 'leaderboard-data' && turn.board) put('board', 'GET /flappy\n'); });
let nunito = null;
const names = async (px, wide, list) => {
  try { await (nunito ??= new FontFace('Nunito', files.get(FONT).slice().buffer, { weight: '700' }).load().then(f => document.fonts.add(f))); } catch {}
  const pics = list.split('\n').slice(0, -1).map(raw => {
    const c = document.createElement('canvas'), g = c.getContext('2d', { willReadFrequently: true }), font = `700 ${px / 0.705}px Nunito, system-ui, sans-serif`, whole = [...new Intl.Segmenter().segment(raw.replace(/[\p{Cc}\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, ' ').trim())].map(s => s.segment);
    g.font = font; let k = whole.length, s = whole.join(''); while (k > 1 && g.measureText(s).width > wide) s = whole.slice(0, --k).join('').trimEnd() + '…';
    c.width = Math.max(1, Math.min(wide + 4, Math.ceil(g.measureText(s).width) + 4)); c.height = Math.ceil(px * 2.2); g.font = font; g.fillStyle = '#f7f5ed'; g.shadowColor = 'rgba(0,0,0,.42)'; g.shadowOffsetX = px * .035; g.shadowOffsetY = px * .07; g.shadowBlur = 1; g.fillText(s, 1, c.height / 2 + px / 2);
    return [c.width, c.height, g.getImageData(0, 0, c.width, c.height).data];
  });
  return new Uint8Array(await new Blob([[px, ...pics.flatMap(p => [p[0], p[1]])].join(' ') + '\n', ...pics.map(p => p[2])]).arrayBuffer());
};
let failed = false;
const fail = e => { if (failed) return; failed = true; log(e); if (!gl && !globalThis.heWebGL) { try { sessionStorage.setItem(GLK, '1'); location.reload(); return; } catch {} } load.textContent = 'The arcade could not start on this device.'; document.body.appendChild(load); };
addEventListener('unhandledrejection', e => { if (/Instance reference|device (was |is )?lost|GPUDevice/i.test(String(e.reason))) fail(e.reason); });
if (game === 'shippy') for (const [q, t] of [['round', 'POST /round\n{"game":"flappy"}'], ['board', 'GET /flappy\n']]) { put(q, t); early.add(q); }
try {
  const get = async (p, ...urls) => { for (const u of urls) { const r = await fetch(u).catch(() => null); if (r?.ok) return files.set(p, new Uint8Array(await r.arrayBuffer())); } };
  await Promise.all([get(FONT, FONT), get('assets/shippy/avatar.png', '../bird-avatar.png', 'assets/shippy/avatar.png')]);
  const { start } = await import('./helium.js?v=1227-a4665e66e');
  const rt = await start({ wasm: 'arcade.wasm?v=1228', files, onsave, jspi: false, onerror: fail, args: ['arcade', '--frames', '--net', NET, ...(game ? ['--game', game] : [])] });
  const tick = t => { if (failed || !rt.alive()) return; rt.call('he_frame', t); requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
  requestAnimationFrame(() => requestAnimationFrame(() => failed || load.remove()));
  document.querySelector('canvas').focus();
} catch (e) { fail(e); }
