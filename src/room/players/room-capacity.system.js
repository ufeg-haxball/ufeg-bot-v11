const { isConfiguredAdminAuth } = require('../../../config/room/admins.config');
const { isPremiumAuth: configuredPremiumAuth } = require('../../../config/room/premium.config');
const { getInitialLanguage, t } = require('../../i18n');

// Reserve before the asynchronous native join completes, so simultaneous
// connections cannot claim the same final slot. Pending joins expire if lost.
function createRoomCapacitySystem({ getRoom, publicLimit, adminReservedSlots = 0,
  premiumReservedSlots = 0, premiumDiscordUrl = '',
  isPremiumAuth = configuredPremiumAuth, deferPremium = false,
  isInternalPlayer = () => false,
  now = Date.now, reservationMs = 30000, scheduleTimeout = setTimeout } = {}) {
  const enabled = publicLimit != null;
  if (enabled && (!Number.isInteger(publicLimit) || publicLimit < 2 || publicLimit > 30
    || !Number.isInteger(adminReservedSlots) || adminReservedSlots < 0
    || !Number.isInteger(premiumReservedSlots) || premiumReservedSlots < 0 || premiumReservedSlots >= publicLimit
    || publicLimit + adminReservedSlots > 33)) throw new TypeError('Invalid room capacity');
  const totalLimit = publicLimit + adminReservedSlots;
  const normalLimit = publicLimit - premiumReservedSlots;
  const pending = new Map();
  const admitted = new Map();
  let disposed = false;
  let reservedSlotsEnabled = true;
  let policyRevision = 0;
  const players = () => getRoom()?.players ?? getRoom()?.getPlayerList?.() ?? [];
  function occupied(excludedId) {
    const ids = new Set(players().filter(p => !isInternalPlayer(p)).map(p => p.id));
    for (const [id, reservation] of pending) {
      if (reservation.expiresAt <= now()) pending.delete(id);
      else ids.add(id);
    }
    ids.delete(excludedId);
    return ids.size;
  }
  function rejectionKey(count, auth, premium = isPremiumAuth(auth)) {
    if (count >= totalLimit) return 'capacity.full';
    if (!reservedSlotsEnabled) return null;
    if (isConfiguredAdminAuth(auth)) return null;
    if (count >= publicLimit) return 'capacity.adminOnly';
    if (count >= normalLimit && !premium) return 'capacity.premiumOnly';
    return null;
  }
  function reserve(id, auth) {
    if (!enabled) return true;
    if (disposed) return false;
    admitted.delete(id);
    const count = occupied(id);
    const rejection = rejectionKey(count, auth);
    if (rejection && rejection !== 'capacity.premiumOnly') return false;
    // Premium denials enter just long enough to receive the requested kick
    // reason; they must never authenticate, join a team or replace an account.
    pending.set(id, { auth, approved: deferPremium ? !reservedSlotsEnabled || isConfiguredAdminAuth(auth) || count < normalLimit : !rejection,
      policyRevision, expiresAt: now() + reservationMs });
    return true;
  }
  function handlePlayerJoin(player, auth = player.auth, verified = false, premium) {
    if (!enabled) return true;
    if (admitted.get(player.id)?.player === player && admitted.get(player.id)?.auth === auth) return true;
    const reservation = pending.get(player.id);
    const reserved = reservation?.approved && reservation.policyRevision === policyRevision
      && reservation.expiresAt > now() && reservation.auth === auth;
    const connected = players().filter(p => p.id !== player.id && !isInternalPlayer(p)).length;
    const count = occupied(player.id);
    const rejection = rejectionKey(count, auth, verified && deferPremium ? premium === true : undefined);
    const allowed = !disposed && connected < totalLimit && (reserved || !rejection);
    if (deferPremium && !verified && !disposed && connected < totalLimit &&
        (!reservedSlotsEnabled || count < publicLimit || isConfiguredAdminAuth(auth))) return true;
    pending.delete(player.id);
    if (allowed) { admitted.set(player.id, { player, auth }); return true; }
    const room = getRoom();
    const language = getInitialLanguage(player);
    const key = connected >= totalLimit ? 'capacity.full' : rejection ?? 'capacity.full';
    const params = { slots: premiumReservedSlots,
      url: premiumDiscordUrl || t(language, 'community.unconfigured') };
    const timer = scheduleTimeout(() => {
      if (disposed || getRoom() !== room || room?.getPlayer?.(player.id) !== player) return;
      if (key === 'capacity.premiumOnly') room.sendAnnouncement?.(
        t(language, key, params), player.id, 0xc1b9b9, 'normal', 0);
      // Native kick reasons are limited to 100 characters; keep the invite
      // intact in the short reason and send the full text privately above.
      room.kickPlayer?.(player.id, t(language,
        key === 'capacity.premiumOnly' ? 'capacity.premiumKick' : key, params).slice(0, 100), false);
    }, 0);
    timer?.unref?.();
    return false;
  }
  function setReservedSlotsEnabled(value) {
    const next = Boolean(value);
    if (reservedSlotsEnabled !== next) { reservedSlotsEnabled = next; policyRevision++; }
    return reservedSlotsEnabled;
  }
  return { reserve, handlePlayerJoin,
    getState: () => ({ reservedSlotsEnabled }),
    setReservedSlotsEnabled,
    toggleReservedSlots: () => setReservedSlotsEnabled(!reservedSlotsEnabled),
    admit: (player, auth, premium) => handlePlayerJoin(player, auth, true, premium),
    forget: id => { pending.delete(id); admitted.delete(id); },
    finalize() { disposed = true; pending.clear(); admitted.clear(); } };
}

module.exports = { createRoomCapacitySystem };
