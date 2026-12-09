'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fakeLdap = require('./ldapFake');
const ldap = require('../src/ldap');
const users = { ada: { dn: 'uid=ada,ou=people,dc=test', password: 'pw-ada', name: 'Ada L', groups: ['cn=haven,ou=groups,dc=test'] }, bo: { dn: 'uid=bo,ou=people,dc=test', password: 'pw-bo', name: 'Bo' } };
const env = (vars) => { for (const k of Object.keys(process.env).filter(k => k.startsWith('LDAP_'))) delete process.env[k]; Object.assign(process.env, vars); };
test('LDAP sign-in by search, then bind as the person', async () => {
  const srv = await fakeLdap({ users, service: { dn: 'cn=svc,dc=test', password: 'svc' } });
  try {
    env({ LDAP_URL: `ldap://127.0.0.1:${srv.port}`, LDAP_BASE_DN: 'ou=people,dc=test', LDAP_BIND_DN: 'cn=svc,dc=test', LDAP_BIND_PASSWORD: 'svc' });
    assert.equal(ldap.isEnabled(), true);
    assert.deepEqual(await ldap.authenticate('ada', 'pw-ada'), { dn: users.ada.dn, displayName: 'Ada L', email: '' });
    assert.equal(await ldap.authenticate('ada', 'wrong'), null);
    assert.equal(await ldap.authenticate('nobody', 'x'), null);
    assert.equal(await ldap.authenticate('ada', ''), null);
    process.env.LDAP_REQUIRED_GROUP = 'cn=haven,ou=groups,dc=test';
    assert.ok(await ldap.authenticate('ada', 'pw-ada'));
    assert.equal(await ldap.authenticate('bo', 'pw-bo'), null);
  } finally { srv.close(); env({}); }
});
test('LDAP sign-in with a DN template escapes the name', async () => {
  const srv = await fakeLdap({ users });
  try {
    env({ LDAP_URL: `ldap://127.0.0.1:${srv.port}`, LDAP_USER_DN_TEMPLATE: 'uid={username},ou=people,dc=test' });
    assert.ok(await ldap.authenticate('bo', 'pw-bo'));
    assert.equal(await ldap.authenticate('bo,ou=x', 'pw-bo'), null);
    assert.ok(srv.binds.includes('uid=bo\\,ou\\=x,ou=people,dc=test'));
  } finally { srv.close(); env({}); }
});
test('LDAP stays off until it is set up', () => {
  env({});
  assert.equal(ldap.isEnabled(), false);
});
