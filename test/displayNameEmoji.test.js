'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeDisplayName } = require('../src/socketHandlers/helpers');
test('display names take emoji, flags and skin tones', () => {
  for (const name of ['Ana 🌸', '🔥Blaze🔥', 'José 👋🏽', '🇺🇸 Sam', '👨‍👩‍👧 fam', '1️⃣ one']) assert.equal(normalizeDisplayName(name).value, name);
});
test('display names still refuse markup and invisible names', () => {
  for (const name of ['a<b>', 'x​y', '‍‍‍', '️️️']) assert.ok(normalizeDisplayName(name).error, name);
});
