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
