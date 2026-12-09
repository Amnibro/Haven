'use strict';
const reports = require('../messageReports');
const { reachableChannel } = require('./channelAccess');
const POLICY_MAX = 7000;
module.exports = function register(socket, ctx) {
  const { io, db, userHasPermission, floodCheck, logAudit } = ctx;
  const staffIn = (user, channelId) => !!user && (!!user.isAdmin || !!userHasPermission(user.id, 'delete_message', channelId));
  const isStaff = (user) => !!user && (!!user.isAdmin || db.prepare('SELECT DISTINCT channel_id FROM message_reports WHERE status = \'open\'').all().some(r => staffIn(user, r.channel_id)) || !!userHasPermission(user.id, 'delete_message'));
  const countFor = (user) => reports.openCount(db, channelId => staffIn(user, channelId));
  const notify = (channelId) => {
    for (const [, s] of io.sockets.sockets) if (s.user && staffIn(s.user, channelId)) s.emit('reports-changed', { open: countFor(s.user), staff: true });
  };
  const policy = () => db.prepare("SELECT value FROM server_settings WHERE key = 'community_policy'").get()?.value || '';
  if (socket.user && !socket.user.botAccount && isStaff(socket.user)) setTimeout(() => socket.emit('reports-changed', { open: countFor(socket.user), staff: true }), 1500);
  socket.on('report-message', (data, callback) => {
    const cb = typeof callback === 'function' ? callback : () => {};
    if (!socket.user || socket.user.botAccount) return cb({ error: 'Not allowed' });
    if (floodCheck('message')) return cb({ error: 'Slow down a moment' });
    const messageId = Number.isInteger(data?.messageId) ? data.messageId : null;
    const message = messageId ? db.prepare('SELECT id, channel_id, user_id, content FROM messages WHERE id = ?').get(messageId) : null;
    const channel = message ? reachableChannel(ctx, socket.user, message.channel_id) : null;
    if (!message || !channel) return cb({ error: 'Message not found' });
    if (channel.is_dm) return cb({ error: 'Reports cover server channels. In a direct message you can block the person instead.' });
    const out = reports.file(db, { reporterId: socket.user.id, message, category: String(data.category || ''), reason: data.reason });
    if (out.error) return cb({ error: out.error });
    if (!out.already) {
      logAudit({ actor: socket.user, action: 'message_reported', target_type: 'message', target_id: message.id, details: { reportId: out.id, category: data.category } });
      notify(message.channel_id);
    }
    cb({ success: true, id: out.id });
  });
  socket.on('get-reports', (data, callback) => {
    const cb = typeof callback === 'function' ? callback : () => {};
    if (!isStaff(socket.user)) return cb({ error: 'Only moderators can see reports' });
    const status = ['open', 'resolved', 'dismissed'].includes(data?.status) ? data.status : 'open';
    cb({ reports: reports.list(db, { status, canSee: channelId => staffIn(socket.user, channelId) }), canEditPolicy: !!socket.user.isAdmin });
  });
  socket.on('handle-report', (data, callback) => {
    const cb = typeof callback === 'function' ? callback : () => {};
    const id = Number.isInteger(data?.id) ? data.id : null;
    const row = id ? db.prepare('SELECT channel_id FROM message_reports WHERE id = ?').get(id) : null;
    if (!row || !staffIn(socket.user, row.channel_id)) return cb({ error: 'Report not found' });
    const done = reports.setStatus(db, { id, status: data.status, handlerId: socket.user.id });
    if (!done) return cb({ error: 'Report not found' });
    logAudit({ actor: socket.user, action: 'report_' + done.status, target_type: 'report', target_id: id, details: {} });
    notify(row.channel_id);
    cb({ success: true });
  });
  socket.on('get-community-policy', (data, callback) => {
    const cb = typeof callback === 'function' ? callback : typeof data === 'function' ? data : () => {};
    cb({ text: policy() });
  });
  socket.on('set-community-policy', (data, callback) => {
    const cb = typeof callback === 'function' ? callback : () => {};
    if (!socket.user?.isAdmin) return cb({ error: 'Only admins can change the community policy' });
    const text = String(data?.text || '').replace(/\r\n/g, '\n').trim();
    if (text.length > POLICY_MAX) return cb({ error: `Keep the policy under ${POLICY_MAX} characters` });
    db.prepare("INSERT INTO server_settings (key, value) VALUES ('community_policy', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(text);
    logAudit({ actor: socket.user, action: 'community_policy_set', target_type: 'server', target_id: null, details: { length: text.length } });
    cb({ success: true });
  });
};
