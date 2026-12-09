'use strict';
const test = require('node:test');
const assert = require('node:assert');
const Database = require('better-sqlite3');
const replies = require('../src/ferryReplies');
function setup() {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT, display_name TEXT);
    CREATE TABLE messages (id INTEGER PRIMARY KEY, content TEXT, user_id INTEGER, is_webhook INTEGER, webhook_username TEXT);
    INSERT INTO users VALUES (1, 'alice', NULL);
    INSERT INTO messages VALUES (5, 'look https://x.com/a/status/1 and <https://example.org/p> ok', 1, 0, NULL);`);
  replies.ensureSchema(db);
  replies.recordPair(db, { havenMessageId: 5, discordMessageId: '223456789012345678', discordChannelId: '323456789012345678' });
  return db;
}
const args = { replyToHavenId: 5, link: { discord_channel_id: '323456789012345678' }, guildId: '123456789012345678' };
test('a Ferry reply line keeps its links unless the host turns them off', () => {
  const db = setup();
  const on = replies.replyLine(db, args);
  assert.match(on, /https:\/\/x\.com/);
  assert.match(on, /discord\.com\/channels/);
  const off = replies.replyLine(db, { ...args, links: false });
  assert.doesNotMatch(off, /https?:|discord\.com|example\.org/);
  assert.match(off, /look 🔗 and 🔗 ok/);
});
