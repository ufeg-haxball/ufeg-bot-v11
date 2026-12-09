const defaults = require('../../../config/rules/substitution.config');
const { announceGameplay } = require('../../i18n/gameplay');
const { t } = require('../../i18n');
const { rebindPlayerMap } = require('../../room/players/player-transfer');
const { getPositionLabel } = require('./position-label');

function configureSubstitutionStadium(stadium) {
  for (const segment of stadium?.segments ?? []) {
    const value = typeof segment.color === 'string' ? parseInt(segment.color, 16) : segment.color;
    if (value !== defaults.segmentColor) continue;
    segment.cMask = defaults.benchFlag;
    segment.cGroup = (Number(segment.cGroup) || 0) | 2 | 4;
  }
  return stadium;
}

function createSubstitutionSystem({ getRoom, getCurrentMapType, getLanguage = () => 'tr', getAssignment = () => null, getVacancies = () => [],
  hasCandidates = () => true, promptCaptains = () => {}, isRestartActive = () => false, config = {} } = {}) {
  const settings = { ...defaults, ...config, positions: { ...defaults.positions, ...config.positions },
    littleMatchPositions: { ...defaults.littleMatchPositions, ...config.littleMatchPositions } };
  const waiting = new Map();
  // Team changes create native discs after selection. Even an unlocked entrant
  // must spawn at the bench once that disc exists.
  const pendingSpawns = new Map();
  let paused = false;
  let ownedPause = false;
  const player = id => getRoom()?.getPlayer?.(id) ?? getRoom()?.players?.find(p => p.id === id);
  const team = p => typeof p?.team === 'object' ? p.team?.id : p?.team;
  const disc = p => p?.disc ?? getRoom()?.getPlayerDisc?.(p?.id);
  function setPause(value) {
    paused = value;
    const room = getRoom();
    if (typeof room?.setGamePaused === 'function') room.setGamePaused(value);
    else room?.pauseGame?.(value);
  }
  function announceEntry(id) {
    const assignment = getAssignment(id);
    const role = getPositionLabel(assignment);
    if (role) {
      announceGameplay(getRoom(), getLanguage, 'gameplay.sub.enterPosition', {
        position: t(getLanguage(id), `formation.role.${role}`),
      }, id, 0xd7d7d7, 'normal', 1);
      return;
    }
    announceGameplay(getRoom(), getLanguage, 'gameplay.sub.enter', {},
      id, 0xd7d7d7, 'normal', 1);
  }
  function release(id, { entering = false } = {}) {
    const record = waiting.get(id);
    if (!record) return;
    waiting.delete(id);
    const d = disc(player(id));
    if (d && (!record.disc || d === record.disc)) {
      getRoom()?.setPlayerDiscProperties?.(id, { cGroup: (Number(d.cGroup) || 0) & ~settings.benchFlag });
    }
    if (entering && team(player(id)) === record.teamId) announceEntry(id);
  }
  function syncPlayers() {
    for (const p of getRoom()?.players ?? getRoom()?.getPlayerList?.() ?? []) {
      const d = disc(p);
      if (d && !waiting.has(p.id) && (d.cGroup & settings.benchFlag)) {
        getRoom()?.setPlayerDiscProperties?.(p.id, { cGroup: d.cGroup & ~settings.benchFlag });
      }
    }
    for (const [id, record] of pendingSpawns) {
      const p = player(id), d = disc(p);
      if (!p) { pendingSpawns.delete(id); waiting.delete(id); continue; }
      if (team(p) !== record.teamId || !d) continue;
      record.disc = d;
      getRoom()?.setPlayerDiscProperties?.(id, { ...record.position,
        xspeed: 0, yspeed: 0, xgravity: 0, ygravity: 0,
        cGroup: waiting.has(id) ? (Number(d.cGroup) || 0) | settings.benchFlag
          : (Number(d.cGroup) || 0) & ~settings.benchFlag });
      pendingSpawns.delete(id);
    }
    for (const [id, record] of waiting) {
      const p = player(id);
      if (!p) { waiting.delete(id); continue; }
      if (team(p) !== record.teamId) continue; // Team event may still be queued.
      const d = disc(p);
      if (!d) continue;
      if (record.disc !== d) {
        record.disc = d;
        getRoom()?.setPlayerDiscProperties?.(id, { ...record.position,
          xspeed: 0, yspeed: 0, xgravity: 0, ygravity: 0,
          cGroup: (Number(d.cGroup) || 0) | settings.benchFlag });
      } else if (!(d.cGroup & settings.benchFlag)) {
        getRoom()?.setPlayerDiscProperties?.(id, { cGroup: (Number(d.cGroup) || 0) | settings.benchFlag });
      }
    }
    if (ownedPause && (!getVacancies().length || !hasCandidates())) {
      ownedPause = false;
      setPause(false);
      announceGameplay(getRoom(), getLanguage, 'gameplay.sub.resume', {}, null, 0x2ecc71);
    }
  }
  function handleSelected({ playerId, teamId, immediate = false }) {
    const little = getCurrentMapType() === 'little_match';
    const game = getRoom()?.gameState;
    const gamePaused = paused || (game?.pauseGameTickCounter ?? 0) > 0;
    const stopped = gamePaused || (game?.state != null && game.state !== 1) || isRestartActive();
    const record = { teamId, disc: null,
      position: (little ? settings.littleMatchPositions : settings.positions)[teamId] };
    if (!record.position) return;
    pendingSpawns.set(playerId, record);
    waiting.delete(playerId);
    if (!little && !stopped && !immediate) {
      waiting.set(playerId, record);
      announceGameplay(getRoom(), getLanguage, 'gameplay.sub.wait', {}, playerId);
    } else if (!little) announceEntry(playerId);
  }
  function handleStoppage() {
    if (getCurrentMapType() !== 'match') return;
    // A selection and stoppage can occur before the queued bench placement.
    // Keep that placement even when the waiting restriction is released.
    for (const id of [...waiting.keys()]) release(id, { entering: true });
    syncPlayers();
    if (!getVacancies().length || !hasCandidates() || paused) return;
    ownedPause = true;
    setPause(true);
    announceGameplay(getRoom(), getLanguage, 'gameplay.sub.start', {}, null, 0xd7d7d7, 'normal', 0);
    promptCaptains();
  }
  function resetAll() {
    for (const id of [...waiting.keys()]) release(id);
    pendingSpawns.clear();
    if (ownedPause) setPause(false);
    ownedPause = false;
    paused = false;
  }
  return { handleSelected, handleStoppage, syncPlayers, resetAll,
    replacePlayer(oldId, newId) {
      rebindPlayerMap(waiting, oldId, newId, player(newId), disc(player(newId)));
      rebindPlayerMap(pendingSpawns, oldId, newId, player(newId), disc(player(newId)));
    },
    isWaiting: id => waiting.has(id),
    handlePlayerTeamChange(id, teamId) {
      if (waiting.has(id) && waiting.get(id).teamId !== teamId) release(id);
      if (pendingSpawns.has(id) && pendingSpawns.get(id).teamId !== teamId) pendingSpawns.delete(id);
    },
    handlePlayerLeave(playerOrId) {
      const id = typeof playerOrId === 'object' ? playerOrId?.id : playerOrId;
      release(id); pendingSpawns.delete(id);
    },
    handleGamePauseChange(value) {
      paused = Boolean(value);
      if (paused) for (const id of [...waiting.keys()]) release(id, { entering: true });
    },
    getState: () => ({ waiting: new Map(waiting), paused, ownedPause }) };
}

module.exports = { configureSubstitutionStadium, createSubstitutionSystem };
