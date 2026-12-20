const { getPlayerDisplayName } = require('./player-display-name');
const { t } = require('../../i18n');
const AFK_MIN_STAY_MS = 60000;

function createAfkSystem({ getRoom, sessions, getCurrentMapType = () => 'warmup',
  isMatchParticipant = () => false,
  onRosterChange = () => {}, now = Date.now, scheduleTimeout = setTimeout,
  cancelTimeout = clearTimeout } = {}) {
  const timers = new Map();
  // Keep the original minimum stay across disconnects and rejected ghost logins.
  // These short-lived records are not bans and never reach persistent storage.
  const reconnectBlocks = new Map();
  function clearReconnectBlock(auth) {
    const block = reconnectBlocks.get(auth);
    if (block) cancelTimeout(block.timer);
    reconnectBlocks.delete(auth);
  }
  function getReconnectBlockUntil(auth) {
    const block = reconnectBlocks.get(auth);
    if (!block) return 0;
    if (now() >= block.until) { clearReconnectBlock(auth); return 0; }
    return block.until;
  }
  function blockReconnect(auth, time) {
    if (!auth) return;
    clearReconnectBlock(auth);
    const block = { until: time + AFK_MIN_STAY_MS, timer: null };
    reconnectBlocks.set(auth, block);
    block.timer = scheduleTimeout(() => {
      if (reconnectBlocks.get(auth) === block) clearReconnectBlock(auth);
    }, AFK_MIN_STAY_MS);
    block.timer?.unref?.();
  }
  const players = () => getRoom()?.players ?? getRoom()?.getPlayerList?.() ?? [];
  function toggle(player, session) {
    const time = now();
    const language = session.language;
    const fail = (key, params = {}) => ({ success: false, message: t(language, key, params) });
    if (session.afk) {
      if (time - session.afkSince < AFK_MIN_STAY_MS) return fail('afk.err.minStay');
      cancelTimeout(timers.get(player.id));
      timers.delete(player.id);
      session.afk = false;
      session.afkSince = null;
      session.afkEndedAt = time;
      onRosterChange();
      return { success: true };
    }
    if (time - (session.joinedAt ?? time) < 60000) return fail('afk.err.joinGrace');
    if (session.afkEndedAt != null && time - session.afkEndedAt < 60000) return fail('afk.err.cooldown');
    const team = typeof player.team === 'object' ? player.team.id : player.team;
    // Shootout maps temporarily put the rest of both rosters in spectators.
    // Their native team does not make them eligible to leave the logical team.
    const phase = getCurrentMapType();
    if ((team !== 0 || isMatchParticipant(player.id)) && !['warmup', 'little_match'].includes(phase)) {
      if (['match', 'shootout', 'penalty', 'penalty_red', 'penalty_blue'].includes(phase)) {
        const name = getPlayerDisplayName(player, session);
        return fail('afk.err.inMatch', { name });
      }
      return fail('afk.err.phase');
    }
    if (players().filter(p => sessions.get(p.id)?.afk).length >= 3) return fail('afk.err.limit');
    session.afk = true;
    session.afkSince = time;
    blockReconnect(session.auth ?? player.auth, time);
    const timer = scheduleTimeout(() => {
      timers.delete(player.id);
      if (sessions.get(player.id) === session && session.afk) getRoom()?.kickPlayer?.(
        player.id, t(language, 'afk.kickReason'), false);
    }, 600000);
    timer?.unref?.();
    timers.set(player.id, timer);
    getRoom()?.setPlayerTeam?.(player.id, 0);
    onRosterChange();
    return { success: true };
  }
  function forget(id) { if (timers.has(id)) cancelTimeout(timers.get(id)); timers.delete(id); }
  return { toggle, forget, getReconnectBlockUntil, finalize() {
    for (const id of [...timers.keys()]) forget(id);
    for (const auth of [...reconnectBlocks.keys()]) clearReconnectBlock(auth);
  } };
}
module.exports = { createAfkSystem };
