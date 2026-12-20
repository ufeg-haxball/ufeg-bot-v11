const defaults = require('../../../config/rules/penalty.config');
const { announceGameplay } = require('../../i18n/gameplay');
const { createPenaltyRunupMonitor } = require('./penalty-runup');
const { isInPenaltyStartZone } = require('./penalty-position');
const { createPenaltyShot } = require('./penalty-shot');
const { getPlayerDisplayName } = require('../../room/players/player-display-name');

const clone = value => Object.assign(Object.create(Object.getPrototypeOf(value ?? {})), value ?? {});
const team = player => typeof player?.team === 'object' ? player.team?.id : player?.team;
const color = value => typeof value === 'string' ? parseInt(value.replace(/^#/, ''), 16) : value;

function getPenaltyDiscId(stadium, config = defaults) {
  const flags = { ...defaults.flags, ...config.flags };
  const index = stadium?.discs?.findIndex(d => d.invMass === 0 && d.color === -1
    && d.cMask === flags.waitingTaker && d.cGroup === (flags.red | flags.blue));
  return index >= 0 ? index : null;
}

// Configure before the stadium is sent to clients. During a penalty only
// synchronized disc/player operations are used, never local segment edits.
function configurePenaltyStadium(stadium, config = defaults) {
  if (!stadium?.segments || !stadium?.discs) return stadium;
  const flags = { ...defaults.flags, ...config.flags };
  for (const [side, values] of Object.entries(defaults.sides)) {
    const areaFlag = side === 'left' ? flags.leftArea : flags.rightArea;
    const keeperFlag = side === 'left' ? flags.leftKeeper : flags.rightKeeper;
    const takerFlag = side === 'left' ? flags.leftTaker : flags.rightTaker;
    for (const segment of stadium.segments) {
      const value = color(segment.color);
      if (values.colors.includes(value)) {
        const penaltyOnly = value === 0x400000 || value === 0x800000;
        // Penalty arcs must not inherit c2 from the HBS: goal kicks use
        // that bit for opponents at the left penalty area.
        segment.cMask = penaltyOnly ? areaFlag : (Number(segment.cMask) || 0) | areaFlag;
        segment.cGroup = (Number(segment.cGroup) || 0) | flags.red | flags.blue;
        if (penaltyOnly) {
          const vertices = stadium.vertices ?? stadium.vertexes ?? [];
          for (const endpoint of [segment.v0, segment.v1]) {
            const vertex = typeof endpoint === 'number' ? vertices[endpoint] : endpoint;
            if (!vertex) continue;
            vertex.cMask = areaFlag;
            vertex.cGroup = (Number(vertex.cGroup) || 0) | flags.red | flags.blue;
          }
        }
      }
      if (value === values.keeperColor) {
        segment.cMask = keeperFlag;
        segment.cGroup = (Number(segment.cGroup) || 0) | flags.red | flags.blue;
      }
      if (values.takerColors.includes(value)) {
        const penaltyOnlyTaker = value === 0x400002 || value === 0x800002;
        // These run-up barriers must not inherit c2/c3 from the map:
        // goal kicks temporarily assign those collision bits to opponents.
        segment.cMask = penaltyOnlyTaker ? takerFlag : (Number(segment.cMask) || 0) | takerFlag;
        segment.cGroup = (Number(segment.cGroup) || 0) | flags.red | flags.blue;
        if (penaltyOnlyTaker) {
          const vertices = stadium.vertices ?? stadium.vertexes ?? [];
          for (const endpoint of [segment.v0, segment.v1]) {
            const vertex = typeof endpoint === 'number' ? vertices[endpoint] : endpoint;
            if (!vertex) continue;
            vertex.cMask = takerFlag;
            vertex.cGroup = (Number(vertex.cGroup) || 0) | flags.red | flags.blue;
          }
        }
      }
    }
  }
  if (getPenaltyDiscId(stadium, { flags }) != null || stadium.discs.length + 1 + 30 > 255) return stadium;
  const template = stadium.discs.find(d => d.radius === 0 && d.invMass === 0) ?? stadium.discs[0];
  if (!template) return stadium;
  const disc = clone(template);
  Object.assign(disc, { radius: 0, invMass: 0, bCoef: 0, damping: 1, color: -1,
    cMask: flags.waitingTaker, cGroup: flags.red | flags.blue,
    pos: Object.assign(clone(template.pos), defaults.hiddenPosition),
    speed: Object.assign(clone(template.speed), { x: 0, y: 0 }),
    gravity: Object.assign(clone(template.gravity), { x: 0, y: 0 }) });
  stadium.discs.push(disc);
  return stadium;
}

function createPenaltySystem({ getRoom, getCurrentMapType, getLanguage = () => 'tr', getGoalkeeper = () => null,
  getSession = () => null,
  getPlayerRole = () => null,
  isPlayerBlocked = () => false,
  OperationType = {}, config = {}, onAwarded = () => {}, onTaken = () => {},
  onCancelled = () => {}, onUnavailable = () => {}, onExpired = () => {},
  onRetry = () => {}, onShotReleased = () => {}, onShotApplied = () => {}, shotConfig = {}, afterShotStep,
  runAfterGameTick = callback => callback(), scheduleTimeout = setTimeout, cancelTimeout = clearTimeout } = {}) {
  const settings = { ...defaults, ...config, flags: { ...defaults.flags, ...config.flags },
    runup: { ...defaults.runup, ...config.runup },
    sides: { left: { ...defaults.sides.left, ...config.sides?.left },
      right: { ...defaults.sides.right, ...config.sides?.right } } };
  const state = { restart: null, tick: 0, paused: false };
  const tracked = new Map();
  const runup = createPenaltyRunupMonitor(settings.runup, settings.ticksPerSecond);
  const shot = createPenaltyShot({ getRoom, config: shotConfig, runAfterGameTick: afterShotStep ?? runAfterGameTick,
    onReleased: onShotReleased, onApplied: onShotApplied });
  let retryTimer = null;
  let pauseOwned = false;
  let changingPause = false;
  let expectedPause = null;
  function setPause(value) {
    changingPause = true;
    try {
      state.paused = value;
      expectedPause = value;
      const room = getRoom();
      if (room?.setGamePaused) room.setGamePaused(value);
      else room?.pauseGame?.(value);
    } finally { changingPause = false; }
  }
  const players = () => getRoom()?.players ?? getRoom()?.getPlayerList?.() ?? [];
  const player = id => getRoom()?.getPlayer?.(id) ?? players().find(p => p.id === id);
  const disc = p => p?.disc ?? getRoom()?.getPlayerDisc?.(p?.id);
  const enabled = () => settings.enabled && (['match', 'little_match'].includes(getCurrentMapType()));
  const announce = (key, params = {}) => announceGameplay(getRoom(), getLanguage, key, params, null, 0xffd166);
  function remember(p) {
    const d = disc(p);
    if (!d) return null;
    const existing = tracked.get(p.id);
    if (existing?.disc === d) return existing;
    const record = { disc: d, room: getRoom(), stadium: getRoom()?.stadium,
      cGroup: Number(d.cGroup) || 0 };
    tracked.set(p.id, record);
    return record;
  }
  function restore(id, record) {
    if (record.room === getRoom() && record.stadium === getRoom()?.stadium && disc(player(id)) === record.disc) {
      getRoom()?.setPlayerDiscProperties?.(id, { cGroup: record.cGroup });
    }
  }
  function setWaitCircle(active, restart = state.restart) {
    if (!restart || getRoom()?.stadium !== restart.stadium) return;
    getRoom()?.setDiscProperties?.(restart.waitDiscId, {
      ...(active ? { x: restart.layout.ball.x, y: restart.layout.ball.y, radius: settings.waitRadius }
        : { x: settings.hiddenPosition.x, y: settings.hiddenPosition.y, radius: 0 }),
      xspeed: 0, yspeed: 0, xgravity: 0, ygravity: 0,
    });
  }
  function projectOutside(p) {
    const restart = state.restart;
    const d = disc(p);
    const area = restart.layout.area;
    if (!d?.pos || d.pos.x < area.minX || d.pos.x > area.maxX
      || d.pos.y < area.minY || d.pos.y > area.maxY) return;
    const padding = (Number(d.radius) || 0) + 0.5;
    const candidates = [
      restart.side === 'left' ? { x: area.maxX + padding, y: d.pos.y }
        : { x: area.minX - padding, y: d.pos.y },
      { x: d.pos.x, y: area.minY - padding },
      { x: d.pos.x, y: area.maxY + padding },
    ];
    candidates.sort((a, b) => Math.hypot(a.x - d.pos.x, a.y - d.pos.y)
      - Math.hypot(b.x - d.pos.x, b.y - d.pos.y));
    getRoom()?.setPlayerDiscProperties?.(p.id, { ...candidates[0], xspeed: 0, yspeed: 0 });
  }
  function syncPlayers() {
    const restart = state.restart;
    if (!restart) return;
    const present = new Set();
    for (const p of players()) {
      if (![1, 2].includes(team(p)) || !disc(p) || isPlayerBlocked(p.id)
        || restart.unavailableIds.has(p.id)) continue;
      present.add(p.id);
      const firstPlacement = tracked.get(p.id)?.disc !== disc(p);
      const record = remember(p);
      const extra = p.id === restart.keeperId ? restart.keeperFlag
        : p.id === restart.takerId ? restart.takerFlag | (restart.phase === 'waiting' ? settings.flags.waitingTaker : 0)
          : restart.areaFlag;
      const next = record.cGroup | extra;
      if (disc(p).cGroup !== next) getRoom()?.setPlayerDiscProperties?.(p.id, { cGroup: next });
      // Clear an initially occupied area once, including newly joined discs.
      // Afterwards the configured native segments own entry restrictions;
      // the conservative placement rectangle must not become a tick barrier.
      if (firstPlacement && p.id !== restart.keeperId && p.id !== restart.takerId) projectOutside(p);
    }
    for (const [id, record] of tracked) {
      if (present.has(id)) continue;
      restore(id, record);
      tracked.delete(id);
    }
  }
  function resetAll({ deferPhysics = false, preservePause = false } = {}) {
    shot.cancel();
    if (retryTimer != null) cancelTimeout(retryTimer);
    retryTimer = null;
    if (pauseOwned) { pauseOwned = false; if (!preservePause) setPause(false); }
    runup.reset();
    const restart = state.restart;
    const records = [...tracked];
    const cleanup = () => {
      if (state.restart && state.restart !== restart) return;
      setWaitCircle(false, restart);
      for (const [id, record] of records) restore(id, record);
    };
    if (deferPhysics) runAfterGameTick(cleanup);
    else cleanup();
    tracked.clear();
    state.restart = null;
  }
  function chooseKeeper(defendingTeamId, goal, unavailableIds = new Set()) {
    const eligible = p => p && team(p) === defendingTeamId && disc(p)?.pos
      && !isPlayerBlocked(p.id) && !unavailableIds.has(p.id);
    const selected = getGoalkeeper(defendingTeamId);
    const designated = typeof selected === 'object' ? selected : player(selected);
    if (eligible(designated)) return designated;
    const priority = { goalkeeper: 0, defender: 1, midfielder: 2, forward: 3, striker: 3 };
    return players().filter(eligible)
      .sort((a, b) => {
        const roleA = String(getPlayerRole(a.id) ?? '').toLowerCase();
        const roleB = String(getPlayerRole(b.id) ?? '').toLowerCase();
        const rankA = priority[roleA] ?? 4;
        const rankB = priority[roleB] ?? 4;
        if (rankA !== rankB) return rankA - rankB;
        return Math.hypot(disc(a).pos.x - goal.x, disc(a).pos.y - goal.y)
          - Math.hypot(disc(b).pos.x - goal.x, disc(b).pos.y - goal.y);
      })[0];
  }
  function ensureKeeper() {
    const restart = state.restart;
    if (!restart) return;
    const current = player(restart.keeperId);
    if (current && team(current) === restart.layout.defendingTeamId && disc(current)
      && !isPlayerBlocked(current.id) && !restart.unavailableIds.has(current.id)) return;
    const record = tracked.get(restart.keeperId);
    if (record) restore(restart.keeperId, record);
    tracked.delete(restart.keeperId);
    const replacement = chooseKeeper(restart.layout.defendingTeamId, restart.layout.keeper, restart.unavailableIds);
    restart.keeperId = replacement?.id ?? null;
    if (replacement) getRoom()?.setPlayerDiscProperties?.(replacement.id, {
      ...restart.layout.keeper, xspeed: 0, yspeed: 0, xgravity: 0, ygravity: 0,
    });
  }
  function handlePlayerUnavailable(playerOrId) {
    const id = typeof playerOrId === 'object' ? playerOrId?.id : playerOrId;
    const restart = state.restart;
    if (!restart) return;
    restart.unavailableIds.add(id);
    ensureKeeper();
    syncPlayers();
  }
  function awardPenalty(event = {}) {
    if (!enabled()) return false;
    const side = event.side ?? (event.teamId === 1 ? 'right' : event.teamId === 2 ? 'left' : null);
    const layout = settings.sides[side];
    const taker = player(event.victimId);
    const keeper = layout && chooseKeeper(layout.defendingTeamId, layout.keeper);
    const waitDiscId = getPenaltyDiscId(getRoom()?.stadium, settings);
    const areaFlag = side === 'left' ? settings.flags.leftArea : settings.flags.rightArea;
    const keeperFlag = side === 'left' ? settings.flags.leftKeeper : settings.flags.rightKeeper;
    const segments = getRoom()?.stadium?.segments ?? [];
    const barriersReady = layout && layout.colors.every(value => segments.some(s => color(s.color) === value
      && (s.cMask & areaFlag))) && segments.some(s => color(s.color) === layout.keeperColor && (s.cMask & keeperFlag));
    if (!layout || !taker || isPlayerBlocked(taker.id) || !disc(taker) || team(taker) !== 3 - layout.defendingTeamId
      || !keeper || waitDiscId == null || !barriersReady) {
      onUnavailable({ event, reason: 'missing_penalty_player_or_stadium_setup' });
      return false;
    }
    resetAll();
    state.restart = { side, layout, takerId: taker.id, keeperId: keeper.id,
      unavailableIds: new Set(),
      teamId: team(taker), areaFlag, keeperFlag,
      takerFlag: side === 'left' ? settings.flags.leftTaker : settings.flags.rightTaker,
      waitDiscId, stadium: getRoom().stadium,
      phase: 'waiting', remainingTicks: Math.round(settings.waitSeconds * settings.ticksPerSecond),
      runupWarnings: 0, foulId: event.foulId };
    getRoom()?.setDiscProperties?.(settings.ballDiscId, { ...layout.ball,
      xspeed: 0, yspeed: 0, xgravity: 0, ygravity: 0 });
    for (const [p, pos] of [[keeper, layout.keeper], [taker, layout.taker]]) {
      getRoom()?.setPlayerDiscProperties?.(p.id, { ...pos, xspeed: 0, yspeed: 0 });
    }
    syncPlayers();
    setWaitCircle(true);
    onAwarded({ ...event, side, takerId: taker.id, keeperId: keeper.id });
    return true;
  }
  function handleGameTick() {
    if (state.paused || getRoom()?.gameState?.pauseGameTickCounter > 0) return;
    if (getRoom()?.gameState?.state === 1) shot.tick();
    const restart = state.restart;
    if (!restart || state.paused || getRoom()?.gameState?.pauseGameTickCounter > 0) return;
    if (getRoom()?.stadium !== restart.stadium) { resetAll(); return; }
    if (getRoom()?.gameState?.state !== 1) return;
    state.tick++;
    ensureKeeper();
    syncPlayers();
    if (restart.phase === 'ready' && runup.sample({
      position: disc(player(restart.takerId))?.pos,
      velocity: disc(player(restart.takerId))?.speed,
      ballPosition: getRoom()?.getBall?.()?.pos, tick: state.tick,
    })) {
      const taker = player(restart.takerId);
      restart.runupWarnings++;
      announce('gameplay.penalty.approach', {
        name: getPlayerDisplayName(taker ?? { id: restart.takerId }, getSession(restart.takerId)),
      });
      if (restart.runupWarnings >= 2) {
        const event = { side: restart.side, reason: 'penalty_runup_repeat' };
        resetAll(); onExpired(event);
        return;
      }
      restart.phase = 'retry';
      pauseOwned = true;
      setPause(true);
      retryTimer = scheduleTimeout(() => {
        retryTimer = null;
        if (state.restart !== restart || getRoom()?.stadium !== restart.stadium) { resetAll(); return; }
        const resume = pauseOwned;
        pauseOwned = false;
        runup.reset();
        restart.phase = 'waiting';
        restart.remainingTicks = Math.round(settings.waitSeconds * settings.ticksPerSecond);
        getRoom()?.setDiscProperties?.(settings.ballDiscId, { ...restart.layout.ball,
          xspeed: 0, yspeed: 0, xgravity: 0, ygravity: 0 });
        for (const [id, position] of [[restart.takerId, restart.layout.taker], [restart.keeperId, restart.layout.keeper]]) {
          if (player(id)) getRoom()?.setPlayerDiscProperties?.(id, { ...position, xspeed: 0, yspeed: 0 });
        }
        syncPlayers(); setWaitCircle(true);
        onRetry({ side: restart.side, takerId: restart.takerId, warnings: restart.runupWarnings });
        if (resume) setPause(false);
      }, settings.runup.retryPauseSeconds * 1000);
      retryTimer?.unref?.();
      return;
    }
    if (restart.phase === 'waiting' && --restart.remainingTicks <= 0) {
      restart.phase = 'ready';
      restart.takeTicks = Math.round(settings.takeSeconds * settings.ticksPerSecond);
      setWaitCircle(false);
      syncPlayers();
    } else if (restart.phase === 'ready' && --restart.takeTicks <= 0
      && isInPenaltyStartZone(getRoom()?.getBall?.()?.pos, restart.layout.ball)) {
      const event = { side: restart.side, reason: 'penalty_timeout' };
      resetAll();
      onExpired(event);
    }
  }
  function handleOperationReceived(type, operation) {
    const restart = state.restart;
    if (!restart || type !== OperationType.SendInput || !(Number(operation?.input) & 16)) return true;
    if (restart.phase !== 'ready' || operation.byId !== restart.takerId) operation.input &= ~16;
    return true;
  }
  function finishPenalty(id, kind = 'kick') {
    const restart = state.restart;
    if (!restart || restart.phase !== 'ready' || restart.takerId !== id) return false;
    if (!enabled() || state.paused || getRoom()?.gameState?.state !== 1
      || getRoom()?.gameState?.pauseGameTickCounter > 0) return false;
    const taker = player(id);
    const d = taker && disc(taker);
    const ball = getRoom()?.getBall?.();
    if (team(taker) !== restart.teamId || !d?.pos || !ball?.pos
      || Math.hypot(d.pos.x - ball.pos.x, d.pos.y - ball.pos.y)
        > (d.radius ?? 15) + (ball.radius ?? 7.8) + (kind === 'contact' ? 0.5 : 4)) return false;
    const event = { side: restart.side, teamId: restart.teamId, takerId: id,
      keeperId: restart.keeperId, foulId: restart.foulId, kind, spot: { ...restart.layout.ball } };
    // Collision and kick callbacks run inside native physics. Release the
    // barriers after that step so subsequent contacts see identical masks
    // on the host and on clients replaying its synchronized operations.
    resetAll({ deferPhysics: true });
    shot.start({ playerId: id, ballDiscId: settings.ballDiscId, origin: event.spot,
      forward: { x: restart.side === 'left' ? -1 : 1, y: 0 } });
    if (kind === 'kick') shot.kick(id);
    onTaken(event);
    return true;
  }
  function handlePlayerBallKick(id) {
    const d = disc(player(id)), b = getRoom()?.getBall?.();
    if (d?.pos && b?.pos && Math.hypot(d.pos.x - b.pos.x, d.pos.y - b.pos.y)
      <= (d.radius ?? 15) + (b.radius ?? 7.8) + 4) shot.contact(id);
    return shot.isActiveFor(id) ? shot.kick(id) : finishPenalty(id, 'kick');
  }
  function handleCollisionDiscVsDisc(discId1, playerId1, discId2, playerId2) {
    const id = discId1 === settings.ballDiscId && playerId1 == null ? playerId2
      : discId2 === settings.ballDiscId && playerId2 == null ? playerId1 : null;
    if (id == null) return false;
    shot.contact(id);
    return finishPenalty(id, 'contact');
  }
  function handlePlayerChange(playerOrId) {
    const id = typeof playerOrId === 'object' ? playerOrId?.id : playerOrId;
    if (shot.isActiveFor(id)) shot.cancel();
    const restart = state.restart;
    if (!restart) return;
    const record = tracked.get(id);
    if (record) restore(id, record);
    tracked.delete(id);
    ensureKeeper();
    syncPlayers();
  }
  function handlePlayerLeave(playerOrId) {
    const id = typeof playerOrId === 'object' ? playerOrId?.id : playerOrId;
    if (shot.isActiveFor(id)) shot.cancel();
    const restart = state.restart;
    if (!restart) return;
    if (restart.takerId === id) {
      const event = { side: restart.side, reason: 'penalty_taker_left' };
      resetAll();
      onExpired(event);
      return;
    }
    // Replace only the keeper; retain the decision, taker, ball and countdown.
    handlePlayerUnavailable(id);
    handlePlayerChange(playerOrId);
  }
  return { settings, state, awardPenalty, handleGameTick, handleOperationReceived, handlePlayerBallKick,
    replacePlayer(oldId, newId) {
      const { rebindPlayerMap, replacePlayerReferences } = require('../../room/players/player-transfer');
      rebindPlayerMap(tracked, oldId, newId, player(newId), disc(player(newId)));
      replacePlayerReferences(state.restart, oldId, newId);
      shot.replacePlayer(oldId, newId);
    },
    handleCollisionDiscVsDisc,
    handlePlayerLeave, handlePlayerUnavailable, handlePlayerTeamChange: handlePlayerChange,
    handleGamePauseChange: value => {
      state.paused = Boolean(value);
      if (expectedPause === Boolean(value)) expectedPause = null;
      else if (!changingPause && retryTimer != null) pauseOwned = false;
    }, resetAll,
    isShotActiveFor: id => shot.isActiveFor(id),
    isRestartActive: () => Boolean(state.restart) };
}

module.exports = { createPenaltySystem, configurePenaltyStadium, getPenaltyDiscId };
