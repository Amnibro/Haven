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
const { channel: groupChannel, member: isMember, rosterIds } = require('../db/groupDms');
const { runSync } = require('../db/transactionSteps');
const { registerGroupDms } = require('./groupDms');
const { isInt } = require('./helpers');

module.exports = function register(socket, ctx) {
  const { db } = ctx;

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

// The key lookups of encryptionKeys.js with the post-quantum keys added, for
// both backends. A field is left out while the account has no such key.
module.exports.pqKeyReads = function pqKeyReads(socket, db) {
  const keyReads = createEncryptionKeyReads(db);
  const withPq = (reply, row) => {
    if (row?.pq_public_key) reply.pqPublicKey = row.pq_public_key;
    if (row?.pq_signing_key) reply.pqSigningKey = row.pq_signing_key;
    return reply;
  };
  return {
    'get-public-key': async (data) => {
      const userId = typeof data?.userId === 'number' ? data.userId : parseInt(data?.userId, 10);
      if (!Number.isSafeInteger(userId) || userId <= 0) return;
      try {
        const row = await keyReads.publicKey(userId);
        socket.emit('public-key-result', withPq({ userId, jwk: row?.public_key ? JSON.parse(row.public_key) : null }, row));
      } catch (err) {
        console.error('Get public key error:', err);
        socket.emit('error-msg', 'Failed to get public key');
      }
    },
    // Every key published before comes along too (newest first), so history
    // signed before a key reset still verifies.
    'get-signing-key': async (data) => {
      const userId = data?.userId;
      if (!Number.isSafeInteger(userId) || userId <= 0) return;
      try {
        const { row, keys, pqKeys } = await keyReads.signingKeys(userId);
        const reply = withPq({
          userId,
          jwk: row?.signing_key ? JSON.parse(row.signing_key) : null,
          keys: keys.map((r) => JSON.parse(r.jwk)),
        }, row);
        if (pqKeys?.length) reply.pqKeys = pqKeys;
        socket.emit('signing-key-result', reply);
      } catch (err) {
        console.error('Get signing key error:', err);
        socket.emit('error-msg', 'Failed to get signing key');
      }
    },
    'get-encrypted-key': async () => {
      try {
        const row = await keyReads.encryptedKey(socket.user.id);
        let publicKey = null;
        if (row?.public_key) {
          try {
            const { kty, crv, x, y } = JSON.parse(row.public_key);
            if (x && y) publicKey = { kty, crv, x, y };
          } catch { /* stored pub key not JSON: send none, the client copes with that */ }
        }
        const reply = withPq({
          encryptedKey: row?.encrypted_private_key || null,
          salt: row?.e2e_key_salt || null,
          hasPublicKey: !!row?.public_key,
          publicKey,
          signingKey: row?.signing_key ? JSON.parse(row.signing_key) : null,
          signingBackup: row?.signing_backup || null,
          state: row?.encrypted_private_key && row.e2e_key_salt ? 'present' : 'empty',
        }, row);
        if (row?.pq_encrypted_key) reply.pqEncryptedKey = row.pq_encrypted_key;
        if (row?.pq_key_salt) reply.pqKeySalt = row.pq_key_salt;
        socket.emit('encrypted-key-result', reply);
      } catch (err) {
        console.error('Get encrypted key error:', err);
        socket.emit('encrypted-key-result', { encryptedKey: null, salt: null, hasPublicKey: false, publicKey: null, state: 'error' });
      }
    },
  };
};
