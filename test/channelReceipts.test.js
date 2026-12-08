'use strict';
const test = require('node:test');
const assert = require('node:assert');
const Database = require('better-sqlite3');
const { readers } = require('../src/dmReceipts');
function setup() {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT, display_name TEXT);
    CREATE TABLE channels (id INTEGER PRIMARY KEY, code TEXT, is_dm INTEGER DEFAULT 0);
    CREATE TABLE channel_members (channel_id INTEGER, user_id INTEGER);
    CREATE TABLE messages (id INTEGER PRIMARY KEY, channel_id INTEGER, user_id INTEGER, thread_id INTEGER);
    CREATE TABLE read_positions (user_id INTEGER, channel_id INTEGER, last_read_message_id INTEGER, PRIMARY KEY (user_id, channel_id));
    CREATE TABLE user_preferences (user_id INTEGER, key TEXT, value TEXT, PRIMARY KEY (user_id, key));
    INSERT INTO users VALUES (1, 'alice', NULL), (2, 'bob', 'Bobby'), (3, 'carol', NULL), (4, 'dave', NULL);
    INSERT INTO channels VALUES (1, 'aaaaaaaa', 0), (2, 'bbbbbbbb', 1);
    INSERT INTO channel_members VALUES (1, 1), (1, 2), (1, 3), (2, 1), (2, 2);
    INSERT INTO messages VALUES (10, 1, 1, NULL), (11, 1, 2, NULL), (12, 1, 1, NULL), (13, 1, 1, 10), (20, 2, 1, NULL);
    INSERT INTO read_positions VALUES (2, 1, 12), (3, 1, 10), (4, 1, 12);
    INSERT INTO user_preferences VALUES (1, 'channel_read_receipts', 'on'), (2, 'channel_read_receipts', 'on'), (3, 'channel_read_receipts', 'on'), (4, 'channel_read_receipts', 'on');`);
  return db;
}
test('your own channel message lists the members who read up to it', () => {
  const db = setup();
  assert.deepStrictEqual(readers(db, 10, 1), { messageId: 10, readers: [{ id: 2, username: 'bob', displayName: 'Bobby' }, { id: 3, username: 'carol', displayName: 'carol' }], more: false });
  assert.deepStrictEqual(readers(db, 12, 1).readers.map(r => r.username), ['bob']);
});
test('someone who left the channel or keeps receipts off is not listed', () => {
  const db = setup();
  db.prepare("UPDATE user_preferences SET value = 'off' WHERE user_id = 2").run();
  assert.deepStrictEqual(readers(db, 12, 1).readers, []);
  db.prepare('DELETE FROM user_preferences WHERE user_id = 3').run();
  assert.deepStrictEqual(readers(db, 10, 1).readers, []);
});
test('receipts off for the asker answers off and names nobody', () => {
  const db = setup();
  db.prepare("DELETE FROM user_preferences WHERE user_id = 1").run();
  assert.deepStrictEqual(readers(db, 10, 1), { messageId: 10, off: true });
});
test('other people\'s messages, thread replies, DMs and unknown ids are refused', () => {
  const db = setup();
  assert.strictEqual(readers(db, 11, 1), null);
  assert.strictEqual(readers(db, 13, 1), null);
  assert.strictEqual(readers(db, 20, 1), null);
  assert.strictEqual(readers(db, 999, 1), null);
  db.prepare('DELETE FROM channel_members WHERE channel_id = 1 AND user_id = 1').run();
  assert.strictEqual(readers(db, 10, 1), null);
});
