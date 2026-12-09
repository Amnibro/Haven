'use strict';
const net = require('net');
const tls = require('tls');
const len = (n) => n < 128 ? Buffer.from([n]) : (b => Buffer.concat([Buffer.from([0x80 | b.length]), b]))(Buffer.from(n.toString(16).padStart(Math.ceil(n.toString(16).length / 2) * 2, '0'), 'hex'));
const tlv = (tag, body) => Buffer.concat([Buffer.from([tag]), len(body.length), body]);
const int = (tag, n) => tlv(tag, (b => b[0] & 0x80 ? Buffer.concat([Buffer.from([0]), b]) : b)(Buffer.from(n.toString(16).padStart(Math.max(2, Math.ceil(n.toString(16).length / 2) * 2), '0'), 'hex')));
const str = (tag, s) => tlv(tag, Buffer.from(String(s), 'utf8'));
const seq = (tag, ...parts) => tlv(tag, Buffer.concat(parts));
function parse(buf, at = 0) {
  if (buf.length < at + 2) return null;
  const tag = buf[at];
  let n = buf[at + 1], off = at + 2;
  if (n & 0x80) { const k = n & 0x7f; if (off + k > buf.length) return null; n = 0; for (let i = 0; i < k; i++) n = n * 256 + buf[off + i]; off += k; }
  if (off + n > buf.length) return null;
  const body = buf.subarray(off, off + n);
  const kids = [];
  if (tag & 0x20) for (let p = 0; p < body.length;) { const c = parse(body, p); if (!c) break; kids.push(c); p = c.end; }
  return { tag, body, kids, end: off + n };
}
const escDn = (s) => String(s).replace(/[\\,+"<>;=#]/g, c => '\\' + c).replace(/^ | $/g, c => '\\' + c);
function config() {
  const e = process.env;
  const url = (e.LDAP_URL || '').trim();
  return { url, bindDn: e.LDAP_BIND_DN || '', bindPassword: e.LDAP_BIND_PASSWORD || '', baseDn: e.LDAP_BASE_DN || '', attr: (e.LDAP_USER_ATTR || 'uid').replace(/[^A-Za-z0-9-]/g, ''), dnTemplate: e.LDAP_USER_DN_TEMPLATE || '', insecure: e.LDAP_TLS_INSECURE === 'true', group: e.LDAP_REQUIRED_GROUP || '' };
}
const isEnabled = () => { const c = config(); return /^ldaps?:\/\//i.test(c.url) && !!(c.dnTemplate || c.baseDn); };
function session(c) {
  const u = new URL(c.url);
  const secure = u.protocol === 'ldaps:';
  const port = Number(u.port) || (secure ? 636 : 389);
  return new Promise((resolve, reject) => {
    const sock = secure ? tls.connect({ host: u.hostname, port, servername: u.hostname, rejectUnauthorized: !c.insecure }) : net.connect({ host: u.hostname, port });
    let buf = Buffer.alloc(0), id = 0;
    const waiting = new Map();
    const timer = setTimeout(() => { sock.destroy(); reject(new Error('LDAP server did not answer')); }, 7000);
    sock.on('data', d => {
      buf = Buffer.concat([buf, d]);
      for (let m = parse(buf); m; m = buf.length ? parse(buf) : null) {
        buf = buf.subarray(m.end);
        const mid = m.kids[0] ? parseInt(m.kids[0].body.toString('hex') || '0', 16) : 0;
        const w = waiting.get(mid);
        if (w) w(m.kids[1]);
      }
    });
    sock.on('error', err => { clearTimeout(timer); reject(err); for (const w of waiting.values()) w(null); });
    sock.once(secure ? 'secureConnect' : 'connect', () => {
      clearTimeout(timer);
      const send = (op, collect) => new Promise(res => {
        const mid = ++id, out = [];
        const t = setTimeout(() => { waiting.delete(mid); res(null); }, 7000);
        waiting.set(mid, (p) => { if (p && collect && (p.tag === 0x64 || p.tag === 0x73)) return void (p.tag === 0x64 && out.push(p)); clearTimeout(t); waiting.delete(mid); res(p ? { op: p, entries: out } : null); });
        sock.write(seq(0x30, int(0x02, mid), op));
      });
      const code = (r) => r && r.op.kids[0] ? parseInt(r.op.kids[0].body.toString('hex') || '0', 16) : -1;
      resolve({
        bind: async (dn, pw) => code(await send(seq(0x60, int(0x02, 3), str(0x04, dn), str(0x80, pw)))) === 0,
        search: async (base, attr, value, attrs) => {
          const r = await send(seq(0x63, str(0x04, base), int(0x0a, 2), int(0x0a, 0), int(0x02, 2), int(0x02, 7), tlv(0x01, Buffer.from([0])), seq(0xa3, str(0x04, attr), str(0x04, value)), seq(0x30, ...attrs.map(a => str(0x04, a)))), true);
          return (r ? r.entries : []).map(e => ({ dn: e.kids[0].body.toString('utf8'), attrs: Object.fromEntries((e.kids[1]?.kids || []).map(a => [a.kids[0].body.toString('utf8').toLowerCase(), (a.kids[1]?.kids || []).map(v => v.body.toString('utf8'))])) }));
        },
        close: () => { try { sock.end(seq(0x30, int(0x02, ++id), Buffer.from([0x42, 0x00]))); } catch { } sock.destroy(); },
      });
    });
  });
}
async function authenticate(username, password) {
  const c = config();
  if (!isEnabled() || !username || !password) return null;
  const s = await session(c);
  try {
    let dn = c.dnTemplate ? c.dnTemplate.replace(/\{username\}/g, escDn(username)) : '';
    let attrs = {};
    if (!dn) {
      if (c.bindDn && !await s.bind(c.bindDn, c.bindPassword)) throw new Error('LDAP service account was refused');
      const hits = await s.search(c.baseDn, c.attr, username, ['cn', 'displayName', 'mail', 'memberOf']);
      if (hits.length !== 1) return null;
      dn = hits[0].dn;
      attrs = hits[0].attrs;
    }
    if (!await s.bind(dn, password)) return null;
    if (c.group && !(attrs.memberof || []).some(g => g.toLowerCase() === c.group.toLowerCase())) return null;
    return { dn, displayName: (attrs.displayname || attrs.cn || [])[0] || '', email: (attrs.mail || [])[0] || '' };
  } finally { s.close(); }
}
module.exports = { isEnabled, authenticate, escDn, _ber: { tlv, int, str, seq, parse } };
