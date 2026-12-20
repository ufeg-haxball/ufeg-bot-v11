const { randomUUID } = require('node:crypto');
const { t } = require('../../i18n');
const { getPlayerDisplayName } = require('./player-display-name');
const { hashBanConnection } = require('./ban-connection');

const ADMIN_BAN_DURATION_MS = 60 * 60_000;

function createAdminBanSystem({ getRoom, getSession = () => null, getTimedBans,
  getAccessPlayer = player => player, OperationType = {}, now = Date.now } = {}) {
  const pending = new Map();
  async function banPlayer(playerId, reason = '', { actorId = 0 } = {}) {
    const target = getRoom()?.getPlayer?.(playerId);
    if (!target || target.id === 0) throw new Error('invalid_ban_target');
    const session = getSession(playerId);
    const identity = getAccessPlayer(target);
    const auth = session?.auth || identity?.auth;
    if (typeof auth !== 'string' || !auth) throw new Error('ban_identity_missing');
    if (pending.has(auth)) return pending.get(auth);
    const service = getTimedBans?.();
    if (typeof service?.banUser !== 'function') throw new Error('ban_service_unavailable');
    const createdAt = now();
    const customReason = String(reason ?? '').trim().slice(0, 100);
    const roomLevel = /^(oda seviyesi|room level)$/iu.test(customReason);
    const reasonKey = roomLevel ? 'banReport.reason.roomLevel' : customReason ? null : 'admin.oneHourBanReason';
    const actor = getRoom()?.getPlayer?.(actorId);
    const actorSession = getSession(actorId);
    // An unregistered player still has a verified room auth. Do not invent a
    // account UID/profile for them; the shared ban service can ban auth alone.
    const record = { uid: session?.uid || null, auth,
      connHash: hashBanConnection(target.conn ?? session?.conn ?? identity?.conn),
      name: getPlayerDisplayName(identity ?? target, session),
      createdAt, enforceAt: createdAt, banTime: createdAt + ADMIN_BAN_DURATION_MS,
      operationId: `admin-ban:${randomUUID()}`,
      reportContext: { language: session?.language, source: roomLevel ? 'room_level' : 'moderation',
        actorType: actorId && actor ? 'player' : 'system',
        actorName: getPlayerDisplayName(actor, actorSession) },
      explainBan: customReason || t('tr', reasonKey), explainBanKey: reasonKey };
    const request = Promise.resolve().then(() => service.banUser(record));
    pending.set(auth, request);
    try { return await request; }
    finally { if (pending.get(auth) === request) pending.delete(auth); }
  }
  function handleOperationReceived(type, operation) {
    if (OperationType.KickBanPlayer == null || type !== OperationType.KickBanPlayer
      || !operation?.ban || operation.reason == null) return true;
    const actor = getRoom()?.getPlayer?.(operation.byId);
    // Native menus require room admin; the host (0) is also trusted. Never
    // turn an unauthorized client's packet into a privileged host ban.
    if (operation.byId !== 0 && !actor?.isAdmin) return false;
    const actorSession = getSession(operation.byId);
    void banPlayer(operation.id, operation.reason, { actorId: operation.byId }).catch(error => {
      console.error('[ADMIN BAN]', error?.code || 'ban_failed');
      if (actor && getRoom()?.getPlayer?.(actor.id) === actor
        && getSession(actor.id) === actorSession) {
        getRoom()?.sendAnnouncement?.(t(actorSession?.language, 'command.failed'),
          actor.id, 0xe74c3c, 'bold', 2);
      }
    });
    // Suppress the original permanent native ban. banUser installs an expiring
    // auth ban and kicks without creating a second, permanent native entry.
    return false;
  }
  return { banPlayer, handleOperationReceived };
}

module.exports = { createAdminBanSystem, ADMIN_BAN_DURATION_MS };
