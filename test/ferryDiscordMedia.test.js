'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
process.env.HAVEN_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'haven-ferrymedia-'));
const Database = require('better-sqlite3');
const storagePath = require.resolve('../src/storage');
const released = [];
require.cache[storagePath] = { id: storagePath, filename: storagePath, loaded: true, exports: { softDelete: async (rel) => { released.push(rel); return true; } } };
const ferry = require('../src/ferry');
const db = new Database(':memory:');
db.exec(`
  CREATE TABLE server_settings (key TEXT PRIMARY KEY, value TEXT);
  CREATE TABLE channels (id INTEGER PRIMARY KEY, code TEXT);
  CREATE TABLE messages (id INTEGER PRIMARY KEY, channel_id INTEGER, user_id INTEGER, content TEXT, e2e_files TEXT, is_archived INTEGER DEFAULT 0);
  CREATE TABLE upload_ownership (rel_path TEXT PRIMARY KEY, user_id INTEGER, bytes INTEGER, scope TEXT);
  CREATE TABLE users (id INTEGER PRIMARY KEY, avatar TEXT, border TEXT, banner TEXT);
  CREATE TABLE user_personas (avatar TEXT);
  CREATE TABLE webhooks (avatar_url TEXT);
  CREATE TABLE roles (icon TEXT);
  CREATE TABLE custom_sounds (filename TEXT);
  CREATE TABLE custom_emojis (filename TEXT);
  CREATE TABLE stickers (filename TEXT);
  CREATE TABLE scheduled_messages (content TEXT);
  INSERT INTO channels VALUES (1, 'general1');
  INSERT INTO messages (id, channel_id, user_id, content) VALUES (10, 1, 7, 'hi /uploads/a1.png and [file:notes.txt](/uploads/b2.txt|1 KB)');
  INSERT INTO messages (id, channel_id, user_id, content) VALUES (11, 1, 7, 'again /uploads/c3.png');
  INSERT INTO messages (id, channel_id, user_id, content) VALUES (12, 1, 7, 'quoting /uploads/c3.png');
  INSERT INTO upload_ownership VALUES ('a1.png', 7, 10, 'channel'), ('b2.txt', 7, 10, 'channel'), ('c3.png', 7, 10, 'channel');
`);
const edits = [];
ferry.initFerry({ db, sanitizeText: (s) => s, editHavenMessage: ({ havenMessageId, channelCode, content }) => { edits.push(channelCode); db.prepare('UPDATE messages SET content = ? WHERE id = ?').run(content, havenMessageId); } });
const cdn = (n) => `https://cdn.discordapp.com/attachments/1/2/${n}?ex=1&is=2&hm=3`;
test('a Ferry upload kept on Discord points the Haven message at Discord and frees the local file', async () => {
  released.length = 0;
  await ferry.keepMediaOnDiscord(10, [{ rel: 'a1.png', name: 'a1.png' }, { rel: 'b2.txt', name: 'notes.txt' }], [{ filename: 'a1.png', url: cdn('a1.png') }, { filename: 'notes.txt', url: cdn('notes.txt') }]);
  const after = db.prepare('SELECT content FROM messages WHERE id = 10').get().content;
  assert.equal(after, `hi ${cdn('a1.png')} and [file:notes.txt](${cdn('notes.txt')}|1 KB)`);
  assert.deepEqual(released.sort(), ['a1.png', 'b2.txt']);
  assert.deepEqual(edits, ['general1']);
});
test('a file still used by another Haven message stays on disk', async () => {
  released.length = 0;
  await ferry.keepMediaOnDiscord(11, [{ rel: 'c3.png', name: 'c3.png' }], [{ filename: 'c3.png', url: cdn('c3.png') }]);
  assert.match(db.prepare('SELECT content FROM messages WHERE id = 11').get().content, /cdn\.discordapp\.com/);
  assert.deepEqual(released, []);
});
test('a reply that is not on Discord\'s media hosts changes nothing', async () => {
  edits.length = 0;
  await ferry.keepMediaOnDiscord(12, [{ rel: 'c3.png', name: 'c3.png' }], [{ filename: 'c3.png', url: 'https://evil.example/c3.png' }]);
  assert.deepEqual(edits, []);
});
test('Ferry links through a backup address when the main one stops answering', async () => {
  const realFetch = global.fetch;
  process.env.PUBLIC_URL = 'https://main.example';
  db.prepare("INSERT OR REPLACE INTO server_settings VALUES ('ferry_fallback_urls', 'https://backup.example/\nhttp://plain.example')").run();
  global.fetch = async (u) => ({ ok: String(u).startsWith('https://backup.example') });
  try {
    assert.equal(ferry.ferryBase(), 'https://main.example');
    await new Promise(r => setTimeout(r, 20));
    assert.equal(ferry.ferryBase(), 'https://backup.example');
  } finally {
    global.fetch = realFetch;
    delete process.env.PUBLIC_URL;
  }
});
test.after(() => fs.rmSync(process.env.HAVEN_DATA_DIR, { recursive: true, force: true }));
