'use strict';
const test = require('node:test');
const assert = require('node:assert');
const Database = require('better-sqlite3');
const cal = require('../src/calendarEvents');
function setup() {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT, display_name TEXT);
    CREATE TABLE channels (id INTEGER PRIMARY KEY, code TEXT);
    INSERT INTO users VALUES (1, 'alice', NULL), (2, 'bob', 'Bobby');
    INSERT INTO channels VALUES (1, 'aaaaaaaa'), (2, 'bbbbbbbb');`);
  cal.ensureTables(db);
  return db;
}
test('members mark free hours and everyone sees who is free when', () => {
  const db = setup();
  cal.setAvailability(db, 1, 1, [500000, 500001, 500002], true);
  cal.setAvailability(db, 1, 2, [500001], true);
  cal.setAvailability(db, 2, 2, [500001], true);
  assert.deepStrictEqual(cal.availability(db, 1, 500000, 500003), [
    { slot: 500000, userId: 1, name: 'alice' },
    { slot: 500001, userId: 1, name: 'alice' },
    { slot: 500001, userId: 2, name: 'Bobby' },
    { slot: 500002, userId: 1, name: 'alice' },
  ]);
  cal.setAvailability(db, 1, 1, [500001, 500002], false);
  cal.setAvailability(db, 1, 1, [500000], true);
  assert.deepStrictEqual(cal.availability(db, 1, 500000, 500003).map(r => [r.slot, r.userId]), [[500000, 1], [500001, 2]]);
  assert.deepStrictEqual(cal.availability(db, 1, 500002, 500010), []);
});
