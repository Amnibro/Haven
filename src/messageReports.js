'use strict';
const CATEGORIES = ['harassment', 'hate', 'spam', 'sexual', 'violence', 'other'];
function ensureSchema(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS message_reports (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      message_id INTEGER NOT NULL,
      channel_id INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
      reporter_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      author_id INTEGER,
      category TEXT NOT NULL,
      reason TEXT NOT NULL DEFAULT '',
      snapshot TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'open',
      handled_by INTEGER,
      handled_at TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_message_reports_status ON message_reports(status, channel_id);
    CREATE INDEX IF NOT EXISTS idx_message_reports_reporter ON message_reports(reporter_id, created_at);`);
}
function file(db, { reporterId, message, category, reason }) {
  if (!CATEGORIES.includes(category)) return { error: 'Pick what is wrong with the message' };
  if (message.user_id === reporterId) return { error: 'You cannot report your own message' };
  const again = db.prepare("SELECT id FROM message_reports WHERE reporter_id = ? AND message_id = ? AND status = 'open'").get(reporterId, message.id);
  if (again) return { id: again.id, already: true };
  const recent = db.prepare("SELECT COUNT(*) AS n FROM message_reports WHERE reporter_id = ? AND created_at > datetime('now', '-1 hour')").get(reporterId).n;
  if (recent >= 7) return { error: 'You have sent a lot of reports this hour. Try again later.' };
  const id = db.prepare('INSERT INTO message_reports (message_id, channel_id, reporter_id, author_id, category, reason, snapshot) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(message.id, message.channel_id, reporterId, message.user_id || null, category, String(reason || '').trim().slice(0, 1000), String(message.content || '').slice(0, 4000)).lastInsertRowid;
  return { id: Number(id) };
}
function list(db, { status = 'open', canSee }) {
  const rows = db.prepare(`SELECT r.*, c.code AS channel_code, c.name AS channel_name,
      COALESCE(ru.display_name, ru.username) AS reporter_name, COALESCE(au.display_name, au.username) AS author_name, COALESCE(hu.display_name, hu.username) AS handler_name,
      EXISTS(SELECT 1 FROM messages m WHERE m.id = r.message_id) AS message_exists
    FROM message_reports r JOIN channels c ON c.id = r.channel_id
    LEFT JOIN users ru ON ru.id = r.reporter_id LEFT JOIN users au ON au.id = r.author_id LEFT JOIN users hu ON hu.id = r.handled_by
    WHERE r.status = ? ORDER BY r.id DESC LIMIT 300`).all(status);
  return rows.filter(r => canSee(r.channel_id)).slice(0, 200);
}
function openCount(db, canSee) {
  return db.prepare("SELECT channel_id, COUNT(*) AS n FROM message_reports WHERE status = 'open' GROUP BY channel_id").all().reduce((s, r) => s + (canSee(r.channel_id) ? r.n : 0), 0);
}
function setStatus(db, { id, status, handlerId }) {
  if (!['open', 'resolved', 'dismissed'].includes(status)) return null;
  const row = db.prepare('SELECT id, channel_id, status FROM message_reports WHERE id = ?').get(id);
  if (!row) return null;
  db.prepare('UPDATE message_reports SET status = ?, handled_by = ?, handled_at = CASE WHEN ? = \'open\' THEN NULL ELSE CURRENT_TIMESTAMP END WHERE id = ?').run(status, status === 'open' ? null : handlerId, status, id);
  return { ...row, status };
}
module.exports = { CATEGORIES, ensureSchema, file, list, openCount, setStatus };
