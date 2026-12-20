'use strict';
const crypto = require('crypto');
const express = require('express');
const fs = require('fs');
const path = require('path');
const { looksEncrypted } = require('../messageLimits');
const { roleGateAllows } = require('../roleGate');
const SUPPORTED_LANGS = ['en', 'fr', 'de', 'es', 'pl', 'ru', 'uk', 'zh', 'pt', 'fa', 'ja', 'ko'];
const DEFAULT_OLLAMA_MODEL = 'hy-mt3:1.8b';
const ISO3_TO_2 = { eng: 'en', fra: 'fr', fre: 'fr', deu: 'de', ger: 'de', spa: 'es', pol: 'pl', rus: 'ru', ukr: 'uk', zho: 'zh', chi: 'zh', cmn: 'zh', por: 'pt', fas: 'fa', per: 'fa', jpn: 'ja', kor: 'ko', ita: 'it', nld: 'nl', dut: 'nl', ara: 'ar', tur: 'tr', swe: 'sv', hin: 'hi', vie: 'vi', tha: 'th', ind: 'id' };
const LANG_NAMES = { en: 'English', fr: 'French', de: 'German', es: 'Spanish', pl: 'Polish', ru: 'Russian', uk: 'Ukrainian', zh: 'Chinese', pt: 'Portuguese (Brazil)', fa: 'Persian', ja: 'Japanese', ko: 'Korean', it: 'Italian', nl: 'Dutch', ar: 'Arabic', tr: 'Turkish', sv: 'Swedish', hi: 'Hindi', vie: 'Vietnamese', th: 'Thai', id: 'Indonesian' };
const SKIP_TYPES = new Set(['welcome', 'notice', 'missed_call']);
const PROFILE_PATHS = [path.join(__dirname, '../../config/translate-local.json'), path.join(__dirname, '../../config/automod-local.json')];
const QUEUE_MAX = 77;
const BACKFILL_MAX = 200;
const BATCH_MAX = 47;
const USER_RPM = 47;
const MAX_TEXT = 4000;
const HASH_LEN = 17;
const TIMEOUT_MS = 45000;
const MASK_RE = /```[\s\S]*?```|`[^`\n]+`|https?:\/\/[^\s<>()]+|\/uploads\/[^\s<>()]+|<@[^>]+>|(?<=^|[\s([{"'])@[\w.-]+|(?<=^|[\s([{"'])#[\w-]+|:[\w+-]+:/g;
const CJK_ARABIC_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Arabic}]/u;
const contentHash = text => crypto.createHash('sha256').update(String(text)).digest('hex').slice(0, HASH_LEN);
const normLang = raw => {
  const c = String(raw || '').trim().toLowerCase().split(/[-_]/)[0].replace(/[^a-z]/g, '').slice(0, 3);
  return ISO3_TO_2[c] || c.slice(0, 2);
};
const maskText = text => {
  const tokens = [];
  const masked = String(text || '').replace(MASK_RE, m => {
    const idx = tokens.length;
    tokens.push(m);
    return `[[HT${idx}]]`;
  });
  return { masked, tokens };
};
const hasTranslatableText = masked => {
  const stripped = String(masked || '').replace(/\[\[\s*HT\d+\s*\]\]/gi, ' ').replace(/[\p{P}\p{S}\p{N}\s]+/gu, '');
  return CJK_ARABIC_RE.test(stripped) || stripped.length >= 2;
};
const unmaskText = (translated, tokens) => {
  const counts = new Map();
  let bad = false;
  const out = String(translated || '').replace(/\[\[\s*HT(\d+)\s*\]\]/gi, (m, d) => {
    const idx = Number(d);
    if (!Number.isInteger(idx) || idx < 0 || idx >= tokens.length) {
      bad = true;
      return m;
    }
    counts.set(idx, (counts.get(idx) || 0) + 1);
    return tokens[idx];
  });
  return !bad && counts.size === tokens.length && [...counts.values()].every(c => c === 1) ? out : null;
};
const safeHttpUrl = raw => {
  try {
    const u = new URL(String(raw || ''));
    return /^https?:$/.test(u.protocol) && !u.username && !u.password ? u : null;
  } catch {
    return null;
  }
};
const parseJsonBlock = raw => {
  const cleaned = String(raw || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  return JSON.parse(cleaned || 'null');
};
const langLabel = code => LANG_NAMES[code] || code.toUpperCase();
const buildDetectPrompt = masked => `Identify the language of the text below. Reply only as JSON: {"lang":"xx"} with the ISO 639-1 2-letter code.\n\n${masked}`;
const buildTranslatePrompt = (masked, targetLang) => `Translate the following text into ${langLabel(targetLang)}. Note that you should only output the translated result without any additional explanation. Preserve every [[HT0]], [[HT1]] token verbatim:\n\n${masked}`;
const ensureTable = db => db.exec('CREATE TABLE IF NOT EXISTS message_translations (message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE, content_hash TEXT NOT NULL, target_lang TEXT NOT NULL, source_lang TEXT NOT NULL, translated TEXT NOT NULL, created_at DATETIME DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (message_id, content_hash, target_lang)); CREATE INDEX IF NOT EXISTS idx_msg_trans_msg ON message_translations(message_id);');
module.exports = function registerAutoTranslate({ app, verifyToken, isBanned, rateLimit, late = {}, fetchImpl = (...a) => fetch(...a), profilePaths = PROFILE_PATHS, getDbImpl = () => require('../database').getDb(), settings = null }) {
  const statusLimiter = rateLimit({ windowMs: 60 * 1000, max: 70, message: { error: 'Rate limit exceeded' } });
  const batchLimiter = rateLimit({ windowMs: 60 * 1000, max: 120, message: { error: 'Rate limit exceeded' } });
  const adminLimiter = rateLimit({ windowMs: 60 * 1000, max: 30, message: { error: 'Rate limit exceeded' } });
  const queue = [];
  const backfill = [];
  const inflight = new Map();
  const budgets = new Map();
  const memo = new Map();
  let busy = false;
  let tableReady = false;
  let hasTypeCol = false;
  let backfillKey = '';
  const db = () => {
    const conn = getDbImpl();
    if (!tableReady && conn) {
      ensureTable(conn);
      hasTypeCol = conn.prepare('PRAGMA table_info(messages)').all().some(c => c.name === 'type');
      tableReady = true;
    }
    return conn;
  };
  const isAdminLive = (conn, userId) => !!conn.prepare('SELECT is_admin FROM users WHERE id = ?').get(userId)?.is_admin;
  const store = settings || {
    get: k => db().prepare('SELECT value FROM server_settings WHERE key = ?').get(k)?.value || '',
    set: (k, v) => db().prepare('INSERT OR REPLACE INTO server_settings (key, value) VALUES (?, ?)').run(k, v)
  };
  const readProfile = () => {
    for (const p of profilePaths) {
      let at = -1;
      try {
        at = fs.statSync(p).mtimeMs;
      } catch {
        continue;
      }
      const cached = memo.get(p);
      if (cached && cached.at === at) return cached.data;
      try {
        const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
        const ok = parsed && safeHttpUrl(parsed.recommendedEndpoint || parsed.endpoint || 'http://127.0.0.1:11434') ? parsed : null;
        memo.set(p, { at, data: ok });
        if (ok) return ok;
      } catch (e) {
        memo.set(p, { at, data: null });
        console.warn('[AutoTranslate] unreadable config:', p, e.message);
      }
    }
    return null;
  };
  const enabled = () => store.get('auto_translate_enabled') === 'true';
  const defaultLang = () => {
    const l = normLang(store.get('auto_translate_default_lang'));
    return SUPPORTED_LANGS.includes(l) ? l : 'en';
  };
  const resolveConfig = () => {
    const rawProv = String(store.get('auto_translate_provider') || 'ollama').trim().toLowerCase();
    const provider = ['ollama', 'libretranslate', 'openai'].includes(rawProv) ? rawProv : 'ollama';
    const profile = provider === 'ollama' ? readProfile() : null;
    const rawEp = String(store.get('auto_translate_endpoint') || (provider === 'ollama' ? (profile?.recommendedEndpoint || profile?.endpoint || 'http://127.0.0.1:11434') : '')).trim();
    const u = safeHttpUrl(rawEp);
    const model = String(store.get('auto_translate_model') || (provider === 'ollama' ? (profile?.translateModel || profile?.model || DEFAULT_OLLAMA_MODEL) : '')).trim();
    const apiKey = String(store.get('auto_translate_api_key') || '').trim();
    return { provider, endpoint: u ? u.href : '', origin: u ? u.origin : '', model, apiKey, unloadAfterQueue: profile ? profile.unloadAfterQueue !== false : true };
  };
  const member = req => {
    const t = req.headers.authorization?.split(' ')[1];
    const u = t ? verifyToken(t) : null;
    if (!u || u.purpose) return null;
    try {
      return isBanned(u.id) ? null : u;
    } catch {
      return null;
    }
  };
  const off = res => res.status(404).json({ error: 'Auto-translation is turned off on this server' });
  const allowedToEnqueue = userId => {
    const now = Date.now();
    const b = budgets.get(userId);
    if (!b || now - b.start > 60 * 1000) {
      budgets.set(userId, { start: now, n: 1 });
      if (budgets.size > 5000) budgets.delete(budgets.keys().next().value);
      return true;
    }
    return ++b.n <= USER_RPM;
  };
  const normalizeResult = (rawText, targetLang, srcRaw, outRaw, tokens) => {
    const srcLang = normLang(srcRaw) || targetLang;
    const restored = unmaskText(outRaw, tokens);
    if (restored === null) throw new Error('Translation dropped a preserved token');
    const clean = restored.trim();
    if (!clean || clean.length > Math.max(rawText.length * 4 + 200, 500)) throw new Error('Translation output out of bounds');
    const same = srcLang === targetLang || clean.toLowerCase() === rawText.trim().toLowerCase();
    return { sourceLang: srcLang, same, translated: same ? '' : clean };
  };
  const knownSourceLang = (messageId, hash) => {
    const row = db().prepare('SELECT source_lang FROM message_translations WHERE message_id = ? AND content_hash = ? LIMIT 1').get(messageId, hash);
    return row?.source_lang ? normLang(row.source_lang) : '';
  };
  const chatCall = async (cfg, messages, json = false) => {
    if (cfg.provider === 'openai') {
      const base = cfg.endpoint.replace(/\/+$/, '');
      const url = /\/chat\/completions$/i.test(base) ? base : `${base}/v1/chat/completions`;
      const headers = { 'Content-Type': 'application/json', ...(cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {}) };
      const body = { ...(cfg.model ? { model: cfg.model } : {}), temperature: 0, messages };
      const r = await fetchImpl(url, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!r.ok) throw new Error(`OpenAI-compatible status ${r.status}`);
      const d = JSON.parse(await r.text());
      return String(d?.choices?.[0]?.message?.content || '');
    }
    if (!cfg.model) throw new Error('No Ollama model configured');
    const r = await fetchImpl(`${cfg.origin}/api/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: cfg.model, stream: false, ...(json ? { format: 'json' } : {}), think: false, keep_alive: '15s', options: { temperature: 0, num_ctx: 2048, num_predict: json ? 47 : 1024 }, messages }), signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!r.ok) throw new Error(`Ollama status ${r.status}`);
    const d = JSON.parse(await r.text());
    return String(d?.message?.content || '');
  };
  const translateOne = async (cfg, rawText, targetLang, knownSrc = '') => {
    const { masked, tokens } = maskText(rawText);
    if (!hasTranslatableText(masked)) return { sourceLang: targetLang, same: true, translated: '' };
    if (!cfg.endpoint) throw new Error('No translation endpoint configured');
    if (cfg.provider === 'libretranslate') {
      const base = cfg.endpoint.replace(/\/+$/, '');
      const url = base.endsWith('/translate') ? base : `${base}/translate`;
      const body = { q: masked, source: 'auto', target: targetLang, format: 'text', ...(cfg.apiKey ? { api_key: cfg.apiKey } : {}) };
      const r = await fetchImpl(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!r.ok) throw new Error(`LibreTranslate status ${r.status}`);
      const d = JSON.parse(await r.text());
      return normalizeResult(rawText, targetLang, d?.detectedLanguage?.language, d?.translatedText, tokens);
    }
    let srcLang = normLang(knownSrc);
    if (!srcLang) {
      const rawDet = await chatCall(cfg, [{ role: 'user', content: buildDetectPrompt(masked) }], true);
      const parsed = parseJsonBlock(rawDet);
      srcLang = normLang(parsed?.lang);
      if (!srcLang) throw new Error('Could not detect source language');
    }
    if (srcLang === targetLang) return { sourceLang: srcLang, same: true, translated: '' };
    const out = await chatCall(cfg, [{ role: 'user', content: buildTranslatePrompt(masked, targetLang) }], false);
    return normalizeResult(rawText, targetLang, srcLang, out, tokens);
  };
  const readCache = (ids, targetLang) => {
    if (!ids.length) return new Map();
    const marks = ids.map(() => '?').join(',');
    const rows = db().prepare(`SELECT message_id, content_hash, source_lang, translated FROM message_translations WHERE target_lang = ? AND message_id IN (${marks})`).all(targetLang, ...ids);
    const out = new Map();
    for (const r of rows) out.set(`${r.message_id}:${r.content_hash}`, { contentHash: r.content_hash, sourceLang: r.source_lang, translated: r.translated, same: r.translated === '' });
    return out;
  };
  const saveCache = (messageId, hash, targetLang, result) => {
    const conn = db();
    conn.prepare('DELETE FROM message_translations WHERE message_id = ? AND content_hash != ?').run(messageId, hash);
    conn.prepare('INSERT OR REPLACE INTO message_translations (message_id, content_hash, target_lang, source_lang, translated) VALUES (?, ?, ?, ?, ?)').run(messageId, hash, targetLang, result.sourceLang, result.translated);
  };
  const emitTranslated = (channelCode, payload) => {
    const io = late?.io;
    if (io && channelCode) io.to(`channel:${channelCode}`).emit('message-translated', { channelCode, ...payload });
  };
  const drain = async () => {
    if (busy) return;
    busy = true;
    let lastCfg = null;
    while (queue.length || backfill.length) {
      const job = queue.length ? queue.shift() : backfill.shift();
      lastCfg = resolveConfig();
      if (!job.done && readCache([job.messageId], job.targetLang).has(`${job.messageId}:${job.hash}`)) continue;
      try {
        const res = await translateOne(lastCfg, job.content, job.targetLang, knownSourceLang(job.messageId, job.hash));
        saveCache(job.messageId, job.hash, job.targetLang, res);
        emitTranslated(job.channelCode, { messageId: job.messageId, contentHash: job.hash, targetLang: job.targetLang, sourceLang: res.sourceLang, translated: res.translated, same: res.same });
        job.done?.(res);
      } catch (e) {
        console.warn('[AutoTranslate] job failed:', e.message);
        job.done?.(null);
      }
    }
    busy = false;
    if (lastCfg && lastCfg.provider === 'ollama' && lastCfg.origin && lastCfg.unloadAfterQueue) {
      fetchImpl(`${lastCfg.origin}/api/generate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: lastCfg.model, keep_alive: 0 }), signal: AbortSignal.timeout(15000) }).catch(() => {});
    }
  };
  const scheduleBackfill = (force = false) => {
    if (!enabled()) return 0;
    const targetLang = defaultLang();
    const cfg = resolveConfig();
    const key = `${targetLang}:${cfg.provider}:${cfg.model}`;
    if (!force && backfillKey === key) return 0;
    backfillKey = key;
    const conn = db();
    const sel = hasTypeCol ? 'm.id, m.content, m.type, c.code, c.is_dm, c.encrypted' : "m.id, m.content, '' AS type, c.code, c.is_dm, c.encrypted";
    const rows = conn.prepare(`SELECT ${sel} FROM messages m JOIN channels c ON c.id = m.channel_id WHERE COALESCE(c.is_dm, 0) = 0 AND COALESCE(c.encrypted, 0) = 0 ORDER BY m.id DESC LIMIT ?`).all(BACKFILL_MAX);
    const cached = readCache(rows.map(r => r.id), targetLang);
    let added = 0;
    backfill.length = 0;
    for (const row of rows) {
      if (!eligible({ is_dm: row.is_dm, encrypted: row.encrypted }, row.content, row.type)) continue;
      const trimmed = row.content.trim();
      const hash = contentHash(trimmed);
      if (cached.has(`${row.id}:${hash}`) || inflight.has(`${row.id}:${hash}:${targetLang}`)) continue;
      if (!hasTranslatableText(maskText(trimmed).masked)) continue;
      backfill.push({ messageId: row.id, channelCode: row.code, content: trimmed, hash, targetLang, done: null });
      added++;
    }
    if (added) drain();
    return added;
  };
  const enqueue = ({ messageId, channelCode, content, targetLang, priority = false }) => {
    const hash = contentHash(content);
    const key = `${messageId}:${hash}:${targetLang}`;
    const existing = inflight.get(key);
    if (existing) return existing;
    if (queue.length >= QUEUE_MAX) return null;
    const pr = new Promise(done => {
      const item = { messageId, channelCode, content, hash, targetLang, done };
      priority ? queue.unshift(item) : queue.push(item);
    }).finally(() => inflight.delete(key));
    inflight.set(key, pr);
    drain();
    return pr;
  };
  const eligible = (channel, content, type) => !!(channel && !channel.is_dm && !channel.encrypted && !SKIP_TYPES.has(String(type || '')) && typeof content === 'string' && content.trim() && content.length <= MAX_TEXT && !looksEncrypted(content));
  const onMessageSaved = (channel, messageId, content, type = '') => {
    if (!enabled() || !Number.isInteger(Number(messageId)) || !eligible(channel, content, type)) return;
    const targetLang = defaultLang();
    const trimmed = content.trim();
    const { masked } = maskText(trimmed);
    if (!hasTranslatableText(masked)) return;
    const hash = contentHash(trimmed);
    if (readCache([Number(messageId)], targetLang).has(`${messageId}:${hash}`)) return;
    enqueue({ messageId: Number(messageId), channelCode: channel.code, content: trimmed, targetLang, priority: false });
  };
  app.get('/api/translate/status', statusLimiter, async (req, res) => {
    if (!member(req)) return res.status(401).json({ error: 'Unauthorized' });
    const on = enabled();
    const cfg = resolveConfig();
    let available = false;
    if (on && cfg.endpoint) {
      if (cfg.provider === 'ollama') {
        try {
          const r = await fetchImpl(`${cfg.origin}/api/tags`, { signal: AbortSignal.timeout(1500) });
          const models = r?.ok ? (JSON.parse(await r.text()).models || []).map(m => m.name) : [];
          available = !!cfg.model && models.includes(cfg.model);
        } catch {
          available = false;
        }
      } else {
        available = cfg.provider === 'libretranslate' || !!cfg.endpoint;
      }
    }
    if (available) scheduleBackfill();
    res.set('Cache-Control', 'no-store').json({ enabled: on, defaultLang: defaultLang(), provider: cfg.provider, model: cfg.provider === 'libretranslate' ? '' : cfg.model, available, supportedLangs: SUPPORTED_LANGS });
  });
  app.post('/api/translate/messages', batchLimiter, express.json({ limit: '17kb' }), (req, res) => {
    const user = member(req);
    if (!user) return res.status(401).json({ error: 'Unauthorized' });
    if (!enabled()) return off(res);
    const channelCode = typeof req.body?.channelCode === 'string' ? req.body.channelCode.trim() : '';
    const targetLang = normLang(req.body?.targetLang);
    const rawIds = Array.isArray(req.body?.messageIds) ? req.body.messageIds : [];
    const messageIds = [...new Set(rawIds.map(n => parseInt(n, 10)).filter(n => Number.isInteger(n) && n > 0))].slice(0, BATCH_MAX);
    if (!channelCode || !SUPPORTED_LANGS.includes(targetLang) || !messageIds.length) return res.status(400).json({ error: 'channelCode, supported targetLang, and messageIds are required' });
    const conn = db();
    const admin = isAdminLive(conn, user.id);
    const ch = conn.prepare('SELECT id, code, is_dm, encrypted, role_gate FROM channels WHERE code = ?').get(channelCode);
    if (!ch || ch.is_dm || ch.encrypted) return res.status(404).json({ error: 'Channel is not eligible for translation' });
    const isMember = admin || !!conn.prepare('SELECT 1 FROM channel_members WHERE channel_id = ? AND user_id = ?').get(ch.id, user.id);
    if (!isMember || (!admin && !roleGateAllows(conn, user.id, ch))) return res.status(403).json({ error: 'Forbidden' });
    const marks = messageIds.map(() => '?').join(',');
    const sel = hasTypeCol ? 'id, content, type' : "id, content, '' AS type";
    const rows = conn.prepare(`SELECT ${sel} FROM messages WHERE channel_id = ? AND id IN (${marks})`).all(ch.id, ...messageIds);
    const cached = readCache(rows.map(r => r.id), targetLang);
    const translations = {};
    const pending = [];
    for (const row of rows) {
      if (!eligible(ch, row.content, row.type)) continue;
      const trimmed = row.content.trim();
      const hash = contentHash(trimmed);
      const hit = cached.get(`${row.id}:${hash}`);
      if (hit) {
        translations[row.id] = hit;
        continue;
      }
      const { masked } = maskText(trimmed);
      if (!hasTranslatableText(masked)) {
        translations[row.id] = { contentHash: hash, sourceLang: targetLang, translated: '', same: true };
        continue;
      }
      if (inflight.has(`${row.id}:${hash}:${targetLang}`)) {
        pending.push(row.id);
        continue;
      }
      if (allowedToEnqueue(user.id) && enqueue({ messageId: row.id, channelCode: ch.code, content: trimmed, targetLang, priority: true })) pending.push(row.id);
    }
    res.set('Cache-Control', 'no-store').json({ targetLang, translations, pending });
  });
  app.post('/api/translate/clear-cache', adminLimiter, (req, res) => {
    const user = member(req);
    const conn = db();
    if (!user || !isAdminLive(conn, user.id)) return res.status(403).json({ error: 'Admin only' });
    const info = conn.prepare('DELETE FROM message_translations').run();
    backfillKey = '';
    res.json({ cleared: info.changes || 0 });
  });
  const timer = setTimeout(() => { try { scheduleBackfill(); } catch {} }, 1700);
  if (typeof timer.unref === 'function') timer.unref();
  return { onMessageSaved, scheduleBackfill, maskText, unmaskText, hasTranslatableText, contentHash, translateOne, resolveConfig, SUPPORTED_LANGS };
};
