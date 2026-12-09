// Changing administrator order never transfers ownership.
const OWNER_AUTH = require('../server.config').loadServerSettings().ownerAuth;

function isOwnerAuth(auth) {
  return typeof auth === 'string' && Boolean(OWNER_AUTH) && auth === OWNER_AUTH;
}

module.exports = { OWNER_AUTH, isOwnerAuth };
