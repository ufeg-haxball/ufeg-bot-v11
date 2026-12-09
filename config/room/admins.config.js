const {
  ownerAuth: OWNER_AUTH,
  managementAuths: MANAGEMENT_AUTHS,
  seniorAdminAuths: SENIOR_ADMIN_AUTHS,
  regularAdminAuths: REGULAR_ADMIN_AUTHS,
  adminAuths: ADMIN_AUTHS,
} = require('../server.config').loadServerSettings();

const adminAuthSet = new Set(ADMIN_AUTHS);
const configuredRoles = new Map();
// Highest title wins if an auth appears in more than one list. A title never
// transfers ownership: owner-only commands still check OWNER_AUTH directly.
for (const [role, auths] of [
  ['admin', REGULAR_ADMIN_AUTHS],
  ['senior', SENIOR_ADMIN_AUTHS],
  ['management', MANAGEMENT_AUTHS],
]) for (const auth of auths) configuredRoles.set(auth, role);
if (OWNER_AUTH) configuredRoles.set(OWNER_AUTH, 'management');

function isConfiguredAdminAuth(auth) {
  return typeof auth === 'string' && adminAuthSet.has(auth);
}

function getConfiguredAdminRole(auth) {
  return typeof auth === 'string' ? configuredRoles.get(auth) ?? null : null;
}

function getPlayerAdminRole(player) {
  if (player?.isAdmin !== true) return null;
  return getConfiguredAdminRole(player.auth) ?? 'temporary';
}

const permissions = Object.freeze({
  kick: ['management', 'senior', 'admin', 'temporary'],
  ban: ['management', 'senior', 'admin', 'temporary'],
  unban: ['management', 'senior', 'admin'],
  reservedSlots: ['management', 'senior'],
  botControl: ['management'],
});

function hasAdminPermission(player, permission) {
  return permissions[permission]?.includes(getPlayerAdminRole(player)) ?? false;
}

module.exports = {
  OWNER_AUTH,
  MANAGEMENT_AUTHS,
  SENIOR_ADMIN_AUTHS,
  REGULAR_ADMIN_AUTHS,
  ADMIN_AUTHS,
  isConfiguredAdminAuth,
  getConfiguredAdminRole,
  getPlayerAdminRole,
  hasAdminPermission,
};
