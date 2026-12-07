'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { pathToFileURL } = require('node:url');
let M;
test.before(async () => { M = (await import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'modules', 'app-autocomplete.js')).href)).default; });
const roles = ['Admin', 'Mod', 'Member', 'Tester', 'Comms Tester', 'Tools Tester'].map((name, id) => ({ id, name }));
const items = (typed, members) => {
  const dropdown = { innerHTML: '', style: {}, parentElement: null, querySelectorAll: () => [], appendChild() {} };
  global.document = { getElementById: (id) => id === 'mention-dropdown' ? dropdown : null, addEventListener() {} };
  global.t = (k) => k;
  try {
    M._showMentionDropdown.call({ ...M, mentionQuery: typed.toLowerCase(), channelMembers: members, _nicknames: {}, user: { isAdmin: true }, _mentionableRoles: roles, _escapeHtml: (s) => String(s) });
    return [...dropdown.innerHTML.matchAll(/<div class="mention-item( active)?" data-username="([^"]*)"/g)].map((m) => ({ name: m[2], active: !!m[1] }));
  } finally { delete global.document; delete global.t; }
};
const member = (id, username) => ({ id, username, loginName: username });
const members = [member(1, 'alice'), member(2, 'bob'), member(3, 'tomsmith')];
test('an admin always gets exactly one highlighted item, the first', () => {
  for (const typed of ['', 'b', 'to', 'te', 'm', 'ev', 'ad']) {
    const list = items(typed, members);
    assert.equal(list.filter((i) => i.active).length, 1, typed);
    assert.equal(list[0].active, true, typed);
  }
});
test('a member that starts with the typed letters comes before a role that merely contains them', () => {
  assert.equal(items('b', members)[0].name, 'bob');
  assert.equal(items('to', members)[0].name, 'tomsmith');
});
test('a role or @everyone typed in full comes first', () => {
  assert.equal(items('everyone', members)[0].name, 'everyone');
  assert.equal(items('Mod', members)[0].name, 'Mod');
});
test('a role is offered first only when no member matches as well', () => {
  assert.equal(items('te', members)[0].name, 'Tester');
});
