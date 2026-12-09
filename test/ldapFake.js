'use strict';
const net = require('net');
const { _ber: { tlv, int, str, seq, parse } } = require('../src/ldap');
module.exports = function fakeLdap({ users, service = null }) {
  const binds = [];
  const server = net.createServer(sock => {
    let buf = Buffer.alloc(0);
    sock.on('error', () => {});
    sock.on('data', d => {
      buf = Buffer.concat([buf, d]);
      for (let m = parse(buf); m; m = buf.length ? parse(buf) : null) {
        buf = buf.subarray(m.end);
        const id = parseInt(m.kids[0].body.toString('hex'), 16);
        const op = m.kids[1];
        const reply = (body) => sock.write(seq(0x30, int(0x02, id), body));
        const result = (tag, code) => reply(seq(tag, int(0x0a, code), str(0x04, ''), str(0x04, '')));
        if (op.tag === 0x60) {
          const dn = op.kids[1].body.toString('utf8'), pw = op.kids[2].body.toString('utf8');
          binds.push(dn);
          const ok = (service && dn === service.dn && pw === service.password) || Object.values(users).some(u => u.dn === dn && u.password === pw);
          result(0x61, ok ? 0 : 49);
        } else if (op.tag === 0x63) {
          const value = op.kids[6].kids[1].body.toString('utf8');
          const u = users[value];
          if (u) reply(seq(0x64, str(0x04, u.dn), seq(0x30, seq(0x30, str(0x04, 'displayName'), seq(0x31, str(0x04, u.name))), seq(0x30, str(0x04, 'memberOf'), seq(0x31, ...(u.groups || []).map(g => str(0x04, g)))))));
          result(0x65, 0);
        }
      }
    });
  });
  return new Promise(res => server.listen(0, '127.0.0.1', () => res({ port: server.address().port, binds, close: () => server.close() })));
};
