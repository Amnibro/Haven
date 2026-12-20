'use strict';
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const test = require('node:test');
const registerAutoTranslate = require('../src/routes/autoTranslate');
const AutoTranslate = require('../plugins/AutoTranslate.plugin.js');
const makeRes = () => {
  const out = { statusCode: 200, headers: {}, body: null };
  return {
    out,
    set(k, v) { out.headers[k] = v; return this; },
    status(c) { out.statusCode = c; return this; },
    json(b) { out.body = b; return this; },
  };
};
const makeDb = () => {
  const db = new Database(':memory:');
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE server_settings (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE users (id INTEGER PRIMARY KEY, is_admin INTEGER DEFAULT 0);
    CREATE TABLE channels (id INTEGER PRIMARY KEY, code TEXT UNIQUE, is_dm INTEGER DEFAULT 0, encrypted INTEGER DEFAULT 0, role_gate TEXT DEFAULT NULL);
    CREATE TABLE channel_members (channel_id INTEGER, user_id INTEGER, PRIMARY KEY (channel_id, user_id));
    CREATE TABLE user_roles (user_id INTEGER, role_id INTEGER, channel_id INTEGER);
    CREATE TABLE messages (id INTEGER PRIMARY KEY, channel_id INTEGER REFERENCES channels(id) ON DELETE CASCADE, user_id INTEGER, content TEXT, type TEXT DEFAULT '');
    INSERT INTO users VALUES (1, 1), (2, 0), (3, 0), (4, 0);
    INSERT INTO channels VALUES (10, 'gen', 0, 0, NULL), (11, 'dm1', 1, 0, NULL), (12, 'sec', 0, 1, NULL), (13, 'gated', 0, 0, '{"mode":"any","roles":[9]}');
    INSERT INTO channel_members VALUES (10, 1), (10, 2), (11, 2), (12, 2), (13, 2), (13, 4);
    INSERT INTO user_roles VALUES (4, 9, NULL);
    INSERT INTO messages VALUES (101, 10, 2, 'Oi tudo bem? https://haven-app.com @alice #gen \`code\` :wave:', ''), (102, 10, 2, 'https://example.com 12345', ''), (103, 11, 2, 'segredo dm', ''), (104, 12, 2, 'segredo e2e', ''), (105, 10, 2, '{"v":2,"iv":"abc","ct":"def"}', ''), (108, 10, 2, 'Bem-vindo', 'welcome'), (107, 13, 4, 'bom dia', '');
  `);
  return db;
};
const makeHarness = ({ settingsMap = {}, fetchImpl, tokens = {} } = {}) => {
  const db = makeDb();
  const routes = {};
  const emits = [];
  const kv = new Map(Object.entries({ auto_translate_enabled: 'true', auto_translate_default_lang: 'en', auto_translate_provider: 'ollama', auto_translate_endpoint: 'http://127.0.0.1:11434', auto_translate_model: 'hy-mt3:1.8b', auto_translate_api_key: 'sk-secret-test', ...settingsMap }));
  const app = { get: (p, ...f) => { routes[`GET ${p}`] = f.at(-1); }, post: (p, ...f) => { routes[`POST ${p}`] = f.at(-1); } };
  const late = { io: { to: room => ({ emit: (ev, data) => emits.push({ room, ev, data }) }) } };
  const engine = registerAutoTranslate({
    app,
    verifyToken: t => tokens[t] || (t === 'admin' ? { id: 1, isAdmin: true } : t === 'user2' ? { id: 2, isAdmin: false } : t === 'user3' ? { id: 3, isAdmin: false } : t === 'user4' ? { id: 4, isAdmin: false } : null),
    isBanned: () => false,
    rateLimit: () => (_req, _res, next) => next(),
    late,
    fetchImpl,
    profilePaths: [],
    getDbImpl: () => db,
    settings: { get: k => kv.get(k) || '', set: (k, v) => kv.set(k, v) },
  });
  return { db, routes, emits, kv, engine };
};
const waitFor = async (fn, tries = 40) => {
  for (let i = 0; i < tries; i++) {
    if (fn()) return;
    await new Promise(r => setTimeout(r, 10));
  }
  throw new Error('Timed out waiting for condition');
};
test('maskText/unmaskText/hasTranslatableText preserve tokens and fail closed', () => {
  const { routes: _, engine } = makeHarness();
  const sample = 'Oi @alice veja https://haven-app.com `x = 1` ```js\nconst a=1;\n``` #gen :smile:';
  const { masked, tokens } = engine.maskText(sample);
  assert.equal(tokens.length, 6);
  assert.equal(masked.includes('https://haven-app.com'), false);
  assert.equal(masked.includes('const a=1'), false);
  assert.equal(engine.unmaskText(masked.replace('Oi', 'Hey'), tokens), sample.replace('Oi', 'Hey'));
  assert.equal(engine.unmaskText(masked.replace('[[HT0]]', ''), tokens), null);
  assert.equal(engine.unmaskText(`${masked} [[HT0]]`, tokens), null);
  assert.equal(engine.unmaskText(`${masked} [[HT99]]`, tokens), null);
  assert.equal(engine.hasTranslatableText('[[HT0]] 1234 !?'), false);
  assert.equal(engine.hasTranslatableText('oi'), true);
  assert.equal(engine.hasTranslatableText('好'), true);
});
test('status endpoint hides secrets and reflects Ollama availability', async () => {
  const calls = [];
  const h = makeHarness({
    fetchImpl: async url => {
      calls.push(url);
      return { ok: true, text: async () => JSON.stringify({ models: [{ name: 'hy-mt3:1.8b' }] }) };
    },
  });
  const unauth = makeRes();
  await h.routes['GET /api/translate/status']({ headers: {} }, unauth);
  assert.equal(unauth.out.statusCode, 401);
  const ok = makeRes();
  await h.routes['GET /api/translate/status']({ headers: { authorization: 'Bearer user2' } }, ok);
  assert.equal(ok.out.statusCode, 200);
  assert.deepEqual(ok.out.body, { enabled: true, defaultLang: 'en', provider: 'ollama', model: 'hy-mt3:1.8b', available: true, supportedLangs: h.engine.SUPPORTED_LANGS });
  assert.equal(JSON.stringify(ok.out.body).includes('sk-secret-test'), false);
  assert.equal(JSON.stringify(ok.out.body).includes('127.0.0.1'), false);
  assert.equal(calls[0], 'http://127.0.0.1:11434/api/tags');
});
test('batch translate enforces DM/E2E/membership/role-gate, caches, emits, and unloads', async () => {
  const calls = [];
  let trCalls = 0;
  const h = makeHarness({
    fetchImpl: async (url, init) => {
      const body = JSON.parse(init.body);
      calls.push({ url, body });
      if (url.endsWith('/api/generate')) return { ok: true, text: async () => '{}' };
      if (body.format === 'json') return { ok: true, text: async () => JSON.stringify({ message: { content: '{"lang":"por"}' } }) };
      trCalls++;
      const out = trCalls === 1 ? 'Hey how are you? [[HT0]] [[HT1]] [[HT2]] [[HT3]] [[HT4]]' : 'Everything is great';
      return { ok: true, text: async () => JSON.stringify({ message: { content: out } }) };
    },
  });
  const dm = makeRes();
  h.routes['POST /api/translate/messages']({ headers: { authorization: 'Bearer user2' }, body: { channelCode: 'dm1', messageIds: [103], targetLang: 'en' } }, dm);
  assert.equal(dm.out.statusCode, 404);
  const enc = makeRes();
  h.routes['POST /api/translate/messages']({ headers: { authorization: 'Bearer user2' }, body: { channelCode: 'sec', messageIds: [104], targetLang: 'en' } }, enc);
  assert.equal(enc.out.statusCode, 404);
  const nonMem = makeRes();
  h.routes['POST /api/translate/messages']({ headers: { authorization: 'Bearer user3' }, body: { channelCode: 'gen', messageIds: [101], targetLang: 'en' } }, nonMem);
  assert.equal(nonMem.out.statusCode, 403);
  const gated = makeRes();
  h.routes['POST /api/translate/messages']({ headers: { authorization: 'Bearer user2' }, body: { channelCode: 'gated', messageIds: [107], targetLang: 'en' } }, gated);
  assert.equal(gated.out.statusCode, 403);
  const first = makeRes();
  h.routes['POST /api/translate/messages']({ headers: { authorization: 'Bearer user2' }, body: { channelCode: 'gen', messageIds: [101, 102, 105, 108], targetLang: 'en' } }, first);
  assert.equal(first.out.statusCode, 200);
  assert.deepEqual(first.out.body.pending, [101]);
  assert.equal(first.out.body.translations[102].same, true);
  assert.equal(first.out.body.translations[105], undefined);
  assert.equal(first.out.body.translations[108], undefined);
  await waitFor(() => h.emits.length === 1 && calls.some(c => c.url.endsWith('/api/generate')));
  assert.equal(h.emits[0].room, 'channel:gen');
  assert.equal(h.emits[0].ev, 'message-translated');
  assert.equal(h.emits[0].data.sourceLang, 'pt');
  assert.equal(h.emits[0].data.translated, 'Hey how are you? https://haven-app.com @alice #gen `code` :wave:');
  assert.equal(calls.find(c => c.url.endsWith('/api/chat')).body.keep_alive, '15s');
  assert.equal(calls.find(c => c.url.endsWith('/api/generate')).body.keep_alive, 0);
  const second = makeRes();
  h.routes['POST /api/translate/messages']({ headers: { authorization: 'Bearer user2' }, body: { channelCode: 'gen', messageIds: [101], targetLang: 'en' } }, second);
  assert.deepEqual(second.out.body.pending, []);
  assert.equal(second.out.body.translations[101].translated, 'Hey how are you? https://haven-app.com @alice #gen `code` :wave:');
  h.db.prepare("UPDATE messages SET content = 'Tudo ótimo' WHERE id = 101").run();
  const edited = makeRes();
  h.routes['POST /api/translate/messages']({ headers: { authorization: 'Bearer user2' }, body: { channelCode: 'gen', messageIds: [101], targetLang: 'en' } }, edited);
  assert.deepEqual(edited.out.body.pending, [101]);
  await waitFor(() => h.emits.length === 2);
  assert.equal(h.emits[1].data.translated, 'Everything is great');
  assert.equal(h.db.prepare('SELECT COUNT(*) AS n FROM message_translations WHERE message_id = 101').get().n, 1);
  const staleAdmin = makeRes();
  h.routes['POST /api/translate/clear-cache']({ headers: { authorization: 'Bearer staleAdmin' } }, staleAdmin);
  assert.equal(staleAdmin.out.statusCode, 403);
  const clearOk = makeRes();
  h.routes['POST /api/translate/clear-cache']({ headers: { authorization: 'Bearer admin' } }, clearOk);
  assert.equal(clearOk.out.statusCode, 200);
});
test('libretranslate and openai adapters translate and handle clear-cache live admin check', async () => {
  const lt = makeHarness({
    settingsMap: { auto_translate_provider: 'libretranslate', auto_translate_endpoint: 'http://127.0.0.1:5000', auto_translate_api_key: 'lt-k' },
    fetchImpl: async (url, init) => {
      const b = JSON.parse(init.body);
      assert.equal(url, 'http://127.0.0.1:5000/translate');
      assert.equal(b.api_key, 'lt-k');
      return { ok: true, text: async () => JSON.stringify({ detectedLanguage: { language: 'en' }, translatedText: 'Olá [[HT0]]' }) };
    },
  });
  const ltRes = await lt.engine.translateOne(lt.engine.resolveConfig(), 'Hello @bob', 'pt');
  assert.deepEqual(ltRes, { sourceLang: 'en', same: false, translated: 'Olá @bob' });
  const oa = makeHarness({
    settingsMap: { auto_translate_provider: 'openai', auto_translate_endpoint: 'http://127.0.0.1:18807', auto_translate_model: 'local', auto_translate_api_key: 'oa-k' },
    fetchImpl: async (url, init) => {
      const body = JSON.parse(init.body);
      assert.equal(url, 'http://127.0.0.1:18807/v1/chat/completions');
      assert.equal(init.headers.Authorization, 'Bearer oa-k');
      const content = body.messages[0].content.includes('Identify the language') ? '{"lang":"por"}' : 'Good morning';
      return { ok: true, text: async () => JSON.stringify({ choices: [{ message: { content } }] }) };
    },
  });
  const oaRes = await oa.engine.translateOne(oa.engine.resolveConfig(), 'Bom dia', 'en');
  assert.deepEqual(oaRes, { sourceLang: 'pt', same: false, translated: 'Good morning' });
  const sameRes = await oa.engine.translateOne(oa.engine.resolveConfig(), 'Bom dia', 'pt', 'por');
  assert.deepEqual(sameRes, { sourceLang: 'pt', same: true, translated: '' });
});
test('onMessageSaved pre-translates public messages only and plugin toggles/restores cleanly', async () => {
  const h = makeHarness({
    fetchImpl: async (url, init) => {
      if (url.endsWith('/api/generate')) return { ok: true, text: async () => '{}' };
      const body = JSON.parse(init.body);
      return { ok: true, text: async () => JSON.stringify({ message: { content: body.format === 'json' ? '{"lang":"pt"}' : 'Good morning' } }) };
    },
  });
  h.engine.onMessageSaved({ id: 11, code: 'dm1', is_dm: 1, encrypted: 0 }, 103, 'bom dia');
  h.engine.onMessageSaved({ id: 12, code: 'sec', is_dm: 0, encrypted: 1 }, 104, 'bom dia');
  h.engine.onMessageSaved({ id: 10, code: 'gen', is_dm: 0, encrypted: 0 }, 105, '{"v":2,"iv":"abc","ct":"def"}');
  assert.equal(h.emits.length, 0);
  h.engine.onMessageSaved({ id: 10, code: 'gen', is_dm: 0, encrypted: 0 }, 107, 'bom dia');
  await waitFor(() => h.emits.length === 1);
  assert.equal(h.emits[0].data.translated, 'Good morning');
  h.db.prepare("INSERT INTO messages VALUES (109, 10, 2, 'tudo certo', '')").run();
  assert.equal(h.engine.scheduleBackfill(true) >= 1, true);
  await waitFor(() => h.db.prepare('SELECT COUNT(*) AS n FROM message_translations WHERE message_id = 109').get().n === 1);
  const prevWin = global.window;
  const prevDoc = global.document;
  const prevStorage = global.localStorage;
  try {
    let row = null;
    const btn = { attrs: {}, textContent: '', listeners: {}, setAttribute(k, v) { this.attrs[k] = v; }, addEventListener(ev, fn) { this.listeners[ev] = fn; } };
    const contentEl = { innerHTML: 'Bom dia<span class="edited-tag">edited</span>', querySelectorAll: s => s.includes('edited-tag') ? [{ cloneNode: () => ({ tag: 'edited' }) }] : [], insertBefore() {}, appendChild() {}, insertAdjacentElement(_pos, el) { row = el; } };
    const msgEl = { dataset: { msgId: '107', rawContent: 'Bom dia', type: '' }, querySelector: s => s === '.at-toggle-row' || s === ':scope .at-toggle-row' ? row : contentEl, querySelectorAll: () => row ? [row] : [] };
    global.window = { i18n: { locale: 'en' }, app: { currentChannel: 'gen', channels: [{ code: 'gen', is_dm: 0 }], _formatContent: s => `<p>${s}</p>` } };
    global.localStorage = { getItem: () => null };
    global.document = {
      querySelectorAll: s => s.includes('107') ? [msgEl] : (row ? [row] : []),
      createElement: tag => tag === 'button' ? btn : { className: '', appendChild() {}, querySelector: () => btn, remove() { row = null; } },
      getElementById: () => null,
      addEventListener() {},
      removeEventListener() {},
    };
    const plugin = new AutoTranslate();
    assert.equal(plugin._targetLang(), 'en');
    const prevNav = global.navigator;
    Object.defineProperty(global, 'navigator', { value: { languages: ['pt-BR', 'en-US'], language: 'pt-BR' }, configurable: true });
    global.window.i18n = { locale: 'en', preference: 'auto' };
    assert.equal(plugin._targetLang(), 'pt');
    global.window.i18n = { locale: 'en', preference: 'en' };
    assert.equal(plugin._targetLang(), 'en');
    global.window.i18n = { locale: 'en', preference: 'auto' };
    global.localStorage = { getItem: k => k === 'haven_locale' ? 'pt' : null };
    assert.equal(plugin._targetLang(), 'pt');
    global.localStorage = { getItem: () => null };
    Object.defineProperty(global, 'navigator', { value: prevNav, configurable: true });
    plugin._applyTranslation(107, 'en', { sourceLang: 'pt', translated: 'Good morning', same: false, contentHash: 'h1' });
    assert.equal(msgEl.dataset.rawContent, 'Bom dia');
    assert.equal(contentEl.innerHTML, '<p>Good morning</p>');
    assert.equal(btn.attrs['aria-pressed'], 'false');
    assert.match(btn.textContent, /Show original/);
    btn.listeners.click({ stopPropagation() {} });
    assert.equal(contentEl.innerHTML, 'Bom dia<span class="edited-tag">edited</span>');
    assert.equal(btn.attrs['aria-pressed'], 'true');
    assert.match(btn.textContent, /Show translation/);
    plugin.stop();
    assert.equal(contentEl.innerHTML, 'Bom dia<span class="edited-tag">edited</span>');
    assert.equal(row, null);
  } finally {
    global.window = prevWin;
    global.document = prevDoc;
    global.localStorage = prevStorage;
  }
});
