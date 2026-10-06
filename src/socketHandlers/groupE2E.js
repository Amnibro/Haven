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
const { registerGroupDms } = require('./groupDms');
const { isInt } = require('./helpers');

module.exports = function register(socket, ctx) {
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
};
