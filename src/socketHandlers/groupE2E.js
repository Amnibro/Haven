/**
 * Group DM key distribution.
 *
 * The server stores wrapped key blobs and never holds a key that opens any of
 * them. It is not passive, though: it enforces the structure that keeps the
 * scheme honest, because a client cannot check these for itself:
 *
 *   - only a current member may publish an epoch
 *   - an epoch must cover EXACTLY the current membership
 *   - epochs are append-only and strictly sequential
 *   - a member reads only their own wrapped blob
 */
const userBlocks = require('../userBlocks');
const createEncryptionKeyReads = require('../db/encryptionKeys');
const { listInvites, channel: groupChannel, member: isMember, rosterIds } = require('../db/groupDms');
const { runSync } = require('../db/transactionSteps');
const { isInt } = require('./helpers');
const { registerGroupDms } = require('./groupDms');
const e2eStale = require('../e2eStale');

module.exports = function register(socket, ctx) {
  const { db } = ctx;
  const keyReads = createEncryptionKeyReads(db);
  // Runs before groupKeys' handler on the same payload: a key entry that is
  // not an object with an integer recipientId clears the list, so that
  // handler refuses it as a malformed publication instead of throwing on it.
  socket.on('publish-group-epoch', (data) => {
    if (data && typeof data === 'object' && Array.isArray(data.keys)
      && data.keys.some((k) => !k || typeof k !== 'object' || !isInt(k.recipientId))) {
      data.keys = null;
    }
  });
  registerGroupDms(socket, socket.on.bind(socket), ctx);
  socket.on('get-group-invites', () => {
    socket.emit('group-dm-invites', { invites: listInvites(db, socket.user.id) });
  });

  /* ── Signing identity ───────────────────────────────
     Pinned exactly like the ECDH key: an unpinned signing key would let an
     operator swap in their own and author messages as anyone. */

  socket.on('publish-signing-key', (data) => {
    if (!data || typeof data !== 'object') return;
    const jwk = data.jwk;
    if (!jwk || jwk.kty !== 'EC' || jwk.crv !== 'P-256' || !jwk.x || !jwk.y) {
      return socket.emit('error-msg', 'Invalid signing key format');
    }
    // Echoed back so a client can tell its own reply from another request's.
    const rid = typeof data.rid === 'string' ? data.rid.slice(0, 64) : undefined;
    // The private key's backup travels with the public key and is stored in
    // the same write, so the two can never disagree.
    const backup = data.backup === undefined ? null : data.backup;
    if (backup !== null && (typeof backup !== 'string' || !backup || backup.length > 4096)) {
      return socket.emit('error-msg', 'Invalid signing key backup');
    }
    const publicJwk = { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y };
    const current = db.prepare('SELECT signing_key FROM users WHERE id = ?').get(socket.user.id);
    // A device whose encryption key is out of date cannot open the signing
    // key backup, and older apps answered that by minting a new signing key
    // and forcing it in: one stale device replaced the account's signing key
    // for every device, sometimes before it had even published its own key.
    // So an existing signing key is only replaced, or its backup rewritten,
    // from a connection that has published the account's current key, and
    // not at all for a while after a device showed up with an old one (see
    // src/e2eStale.js), which also stops a first key being set up then. A
    // client that names the encryption key it holds is judged by that.
    const pub = db.prepare('SELECT public_key FROM users WHERE id = ?').get(socket.user.id);
    let pinnedEcdh = null;
    try { pinnedEcdh = pub && pub.public_key ? JSON.parse(pub.public_key) : null; } catch { /* stored key not JSON: nothing to compare against */ }
    const claimed = data.ecdh && typeof data.ecdh === 'object' ? data.ecdh : null;
    const existing = current && current.signing_key ? JSON.parse(current.signing_key) : null;
    const changes = !existing || existing.x !== publicJwk.x || existing.y !== publicJwk.y || !!backup;
    const stale = claimed
      ? !!(pinnedEcdh && (claimed.x !== pinnedEcdh.x || claimed.y !== pinnedEcdh.y))
      : e2eStale.isStale(socket.user.id) || (!!existing && !socket.e2eKeyProven);
    if (stale && changes) {
      console.warn(`[E2E] User ${socket.user.id} tried to replace signing key from a device that has not shown the current key, blocked`);
      return socket.emit('signing-key-conflict', { existing, rid, stale: true });
    }
    if (current && current.signing_key && !data.force) {
      const existing = JSON.parse(current.signing_key);
      if (existing.x !== publicJwk.x || existing.y !== publicJwk.y) {
        console.warn(`[E2E] User ${socket.user.id} tried to overwrite signing key, blocked`);
        return socket.emit('signing-key-conflict', { existing, rid });
      }
    }
    const stored = JSON.stringify(publicJwk);
    db.transaction(() => {
      if (backup) {
        db.prepare('UPDATE users SET signing_key = ?, signing_backup = ? WHERE id = ?').run(stored, backup, socket.user.id);
      } else {
        db.prepare('UPDATE users SET signing_key = ? WHERE id = ?').run(stored, socket.user.id);
      }
      // Append-only: a replaced key stays on record for the messages it signed.
      db.prepare('INSERT OR IGNORE INTO user_signing_keys (user_id, fp, jwk) VALUES (?, ?, ?)')
        .run(socket.user.id, `${publicJwk.x}.${publicJwk.y}`, stored);
    })();
    socket.emit('signing-key-published', { rid });
  });

  /**
   * A user's current signing key, plus every key they have published before
   * (newest first), so history signed before a key reset still verifies.
   */
  socket.on('get-signing-key', async (data) => {
    const userId = isInt(data && data.userId) ? data.userId : null;
    if (!userId) return;
    try {
      const { row, keys: history, pqKeys: pqHist } = await keyReads.signingKeys(userId);
      const keys = history.map((r) => JSON.parse(r.jwk));
      const res = { userId, jwk: row && row.signing_key ? JSON.parse(row.signing_key) : null, keys };
      if (row?.pq_signing_key) res.pqSigningKey = row.pq_signing_key;
      if (pqHist && pqHist.length) res.pqKeys = pqHist;
      socket.emit('signing-key-result', res);
    } catch (err) {
      console.error('Get signing key error:', err);
      socket.emit('error-msg', 'Failed to get signing key');
    }
  });

  // Someone who blocked you cannot be put in a group with you by you
  // (src/userBlocks.js). The group handlers live in groupDms.js; this runs
  // ahead of them and drops a refused request before they see it. Only the
  // people a request would newly add count, as in invite-group-dm. Blocks
  // live in the SQLite database only, so PostgreSQL requests pass through.
  socket.use(([event, data], next) => {
    if ((event !== 'start-group-dm' && event !== 'invite-group-dm') || !data || typeof data !== 'object'
      || db.kind === 'postgres') return next();
    let ids = Array.isArray(data.userIds) ? data.userIds.filter(isInt) : [];
    if (event === 'invite-group-dm') {
      const ch = groupChannel(db, data.code, { groupOnly: true });
      if (!ch || !isMember(db, ch.id, socket.user.id)) return next();
      const roster = runSync(rosterIds(db, ch.id));
      ids = ids.filter((id) => !roster.includes(id));
    }
    if (!userBlocks.whoBlocked(db, socket.user.id, ids).length) return next();
    socket.emit('error-msg', userBlocks.GROUP_BLOCKED_ERROR);
  });
};
