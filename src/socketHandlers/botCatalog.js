'use strict';
const crypto = require('crypto');
const { safeGet } = require('../safeFetch');
const { postWebhookCallback } = require('../webhookCallback');
const { cleanWebhookName, cleanWebhookAvatarUrl } = require('../webhookFields');
const { reachableChannelByCode } = require('./channelAccess');
const cache = { url: '', at: 0, bots: [] };
const httpsUrl = (u) => typeof u === 'string' && /^https:\/\/[^\s]+$/i.test(u.trim()) && u.trim().length <= 1024 ? u.trim() : '';
function cleanEntry(b) {
  if (!b || typeof b !== 'object') return null;
  const name = cleanWebhookName(String(b.name || ''));
  if (!name) return null;
  const commands = (Array.isArray(b.commands) ? b.commands : []).slice(0, 25).map(c => ({ command: String(c?.command || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 32), description: String(c?.description || '').trim().slice(0, 100), conversational: c?.conversational === true })).filter(c => c.command);
  return { name, description: String(b.description || '').trim().slice(0, 300), avatar: httpsUrl(b.avatar), homepage: httpsUrl(b.homepage), callbackUrl: httpsUrl(b.callbackUrl), installUrl: httpsUrl(b.installUrl), commands };
}
async function loadCatalog(url) {
  if (!url) return [];
  if (cache.url === url && Date.now() - cache.at < 10 * 60000) return cache.bots;
  const res = await safeGet(url, { timeoutMs: 7000, maxBytes: 512 * 1024, headers: { Accept: 'application/json' } });
  if (res.status !== 200) throw new Error(`Catalog answered ${res.status}`);
  const json = JSON.parse(res.body.toString('utf8'));
  const bots = (Array.isArray(json?.bots) ? json.bots : []).slice(0, 100).map(cleanEntry).filter(Boolean);
  Object.assign(cache, { url, at: Date.now(), bots });
  return bots;
}
module.exports = function register(socket, ctx) {
  const { db, userHasPermission, logAudit } = ctx;
  const setting = (k) => db.prepare('SELECT value FROM server_settings WHERE key = ?').get(k)?.value || '';
  const canInstall = () => !!socket.user && (socket.user.isAdmin || userHasPermission(socket.user.id, 'manage_webhooks'));
  socket.on('bot-catalog', async (data, callback) => {
    const cb = typeof callback === 'function' ? callback : typeof data === 'function' ? data : () => {};
    const url = setting('bot_catalog_url');
    try { cb({ url, bots: await loadCatalog(url), canInstall: canInstall(), canEdit: !!socket.user?.isAdmin }); } catch (err) { cb({ url, bots: [], error: 'The bot catalog could not be read', canInstall: canInstall(), canEdit: !!socket.user?.isAdmin }); }
  });
  socket.on('set-bot-catalog-url', (data, callback) => {
    const cb = typeof callback === 'function' ? callback : () => {};
    if (!socket.user?.isAdmin) return cb({ error: 'Only admins can change the bot catalog' });
    const raw = String(data?.url || '').trim();
    const url = httpsUrl(raw);
    if (raw && !url) return cb({ error: 'Use an https:// address' });
    db.prepare("INSERT INTO server_settings (key, value) VALUES ('bot_catalog_url', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(url);
    cache.at = 0;
    logAudit({ actor: socket.user, action: 'bot_catalog_set', target_type: 'server', target_id: null, details: { url } });
    cb({ success: true });
  });
  socket.on('bot-catalog-install', async (data, callback) => {
    const cb = typeof callback === 'function' ? callback : () => {};
    if (!canInstall()) return cb({ error: 'You don\'t have permission to manage webhooks' });
    const channel = reachableChannelByCode(ctx, socket.user, String(data?.channelCode || ''));
    if (!channel || channel.is_dm) return cb({ error: 'Channel not found' });
    if (channel.encrypted) return cb({ error: 'Bots are not available in encrypted channels' });
    let bots;
    try { bots = await loadCatalog(setting('bot_catalog_url')); } catch { return cb({ error: 'The bot catalog could not be read' }); }
    const entry = bots.find(b => b.name === data?.name);
    if (!entry) return cb({ error: 'That bot is no longer in the catalog' });
    const token = crypto.randomBytes(32).toString('hex');
    const id = db.transaction(() => {
      const row = db.prepare('INSERT INTO webhooks (channel_id, name, token, created_by, avatar_url, callback_url) VALUES (?, ?, ?, ?, ?, ?)').run(channel.id, entry.name, token, socket.user.id, cleanWebhookAvatarUrl(entry.avatar) || null, entry.callbackUrl || null);
      const add = db.prepare('INSERT OR REPLACE INTO bot_commands (webhook_id, command, description, conversational) VALUES (?, ?, ?, ?)');
      if (entry.callbackUrl) entry.commands.forEach(c => add.run(row.lastInsertRowid, c.command, c.description, c.conversational ? 1 : 0));
      return Number(row.lastInsertRowid);
    })();
    logAudit({ actor: socket.user, action: 'bot_catalog_install', target_type: 'webhook', target_id: id, details: { name: entry.name, channel: channel.name } });
    let told = false;
    if (entry.installUrl) {
      const payload = JSON.stringify({ event: 'install', token, server: (process.env.PUBLIC_URL || '').trim().replace(/\/+$/, '') || null, channelCode: channel.code, channelName: channel.name });
      told = await postWebhookCallback(entry.installUrl, payload, { 'Content-Type': 'application/json', 'User-Agent': 'Haven-Webhook/1.0' }, { allowPrivateCallbacks: process.env.HAVEN_ALLOW_PRIVATE_CALLBACKS === 'true', timeoutMs: 10000 }).then(() => true).catch(() => false);
    }
    cb({ success: true, id, token: told ? null : token, told });
  });
};
