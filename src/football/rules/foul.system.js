const defaultConfig = require("../../../config/rules/foul.config");
const { captureRefereeSnapshot } = require('./referee-snapshot');
const { normalizeLanguage, t } = require("../../i18n");
const { getPlayerDisplayName } = require('../../room/players/player-display-name');

const TEAM = Object.freeze({ SPECTATORS: 0, RED: 1, BLUE: 2 });
const SANCTIONS = new Set(["none", "warning", "yellow", "red"]);
const SEND_INPUT_MASK = 31;

function getPlayers(room) {
  if (Array.isArray(room?.players)) return room.players;
  return room?.getPlayerList?.() ?? [];
}

function getTeamId(player) {
  return typeof player?.team === "object" ? player.team?.id : player?.team;
}

function copyVector(vector) {
  return Number.isFinite(vector?.x) && Number.isFinite(vector?.y)
    ? { x: vector.x, y: vector.y }
    : null;
}

// First swept-disc contact in one native step. Unknown times cannot break a tie.
function contactTime(a,b) {
  if (!a?.pos || !b?.pos || !a.speed || !b.speed) return null;
  const x=b.pos.x-a.pos.x, y=b.pos.y-a.pos.y;
  const vx=b.speed.x-a.speed.x, vy=b.speed.y-a.speed.y;
  const c=x*x+y*y-(a.radius+b.radius)**2;
  if (c<=0) return 0;
  const u=vx*vx+vy*vy, v=x*vx+y*vy;
  const t=(-v-Math.sqrt(v*v-u*c))/u;
  return t>=0 && t<=1 ? t : null;
}
function at(sample,t) {
  return { x:sample.pos.x+t*sample.speed.x, y:sample.pos.y+t*sample.speed.y };
}

function createFoulSystem({
  getRoom,
  getCurrentMapType,
  getSession = () => null,
  OperationType = {},
  config = {},
  runAfterGameTick = (callback) => callback(),
  decideFoul,
  isTeamAttacking = () => false,
  isPlayerExcluded = () => false,
  deferAnnouncement = false,
  externalMotion = false,
  isSliding = () => true,
  onFoul,
} = {}) {
  if (typeof getRoom !== "function" || typeof getCurrentMapType !== "function") {
    throw new TypeError("getRoom ve getCurrentMapType gereklidir.");
  }

  const settings = { ...defaultConfig, ...config };
  const lockTicks = Math.max(
    1,
    Math.round(settings.victimLockSeconds * settings.ticksPerSecond),
  );
  const nonAttackingLockTicks = Math.max(
    1,
    Math.round(settings.nonAttackingVictimLockSeconds * settings.ticksPerSecond),
  );
  const slides = new Map();
  const pendingContacts = new Set();
  const locks = new Map();
  const syntheticInputs = new Set();
  const history = [];
  const motionSamples = new Map();
  let refereeSnapshot = null;
  let refereeSnapshotTick = -Infinity;
  let refereeSnapshotRoom = null;
  let paused = false;
  let tick = 0;
  let slideSequence = 0;
  let foulSequence = 0;
  let generation = 0;
  let lastFoul = null;

  function enabled() {
    return settings.enabled
      && settings.trackedPhases.includes(getCurrentMapType());
  }

  function getPlayer(playerId) {
    return getRoom()?.getPlayer?.(playerId)
      ?? getPlayers(getRoom()).find((player) => player.id === playerId)
      ?? null;
  }

  function getDisc(playerId) {
    const player = getPlayer(playerId);
    return player?.disc ?? getRoom()?.getPlayerDisc?.(playerId) ?? null;
  }

  function sendInput(playerId, input) {
    const room = getRoom();
    if (typeof room?.fakeSendPlayerInput !== "function") return;
    syntheticInputs.add(playerId);
    try {
      room.fakeSendPlayerInput(Number(input) & SEND_INPUT_MASK, playerId);
    } finally {
      syntheticInputs.delete(playerId);
    }
  }

  function announceFoul(event) {
    const room = getRoom();
    for (const recipient of getPlayers(room)) {
      const language = normalizeLanguage(getSession(recipient.id)?.language);
      require('../../i18n/message-theme').sendTranslated(room, language, 'foul.called', {
          teamId: event.victimTeamId,
          team: t(language, event.victimTeamId === TEAM.RED ? 'flow.team.red' : 'flow.team.blue'),
        },
        recipient.id,
        { style: 'normal', sound: 1 },
      );
    }
  }

  function unlockPlayer(playerId, restoreInput = true) {
    const lock = locks.get(playerId);
    if (!lock) return false;
    locks.delete(playerId);
    return true;
  }

  function lockPlayer(playerId, attacking) {
    const player = getPlayer(playerId);
    if (!player) return null;
    const previous = locks.get(playerId);
    const lock = previous ?? {
      playerId,
      rawInput: Number(player.input) & SEND_INPUT_MASK,
      startedAtTick: tick,
    };
    lock.remainingTicks = Math.max(previous?.remainingTicks ?? 0,
      attacking ? lockTicks : nonAttackingLockTicks);
    locks.set(playerId, lock);
    return lock;
  }

  function limitVictimSpeed(playerId) {
    const speed = getDisc(playerId)?.speed;
    if (!speed) return;
    const length = Math.hypot(speed.x, speed.y);
    const maximum = Math.max(0, Number(settings.victimMaxMoveSpeed) || 0.55);
    if (length <= maximum) return;
    getRoom()?.setPlayerDiscProperties?.(playerId, {
      xspeed: speed.x * maximum / length,
      yspeed: speed.y * maximum / length,
    });
  }

  function normalizeDecision(candidate) {
    if (candidate.impactSpeed < settings.minImpactSpeed) {
      return { isFoul: false, sanction: "none", reason: "light_contact" };
    }
    const proposed = typeof decideFoul === "function"
      ? decideFoul(candidate)
      : null;
    if (proposed === false || proposed?.isFoul === false) {
      return { isFoul: false, sanction: "none", reason: proposed?.reason ?? "rejected" };
    }
    const sanction = SANCTIONS.has(proposed?.sanction)
      ? proposed.sanction
      : settings.defaultSanction;
    return {
      ...proposed,
      isFoul: true,
      sanction: SANCTIONS.has(sanction) ? sanction : "none",
      reason: proposed?.reason ?? "slide_player_contact_without_ball",
    };
  }

  function commitFoul(candidate, decision, goalTeam) {
    const offender = getPlayer(candidate.offenderId);
    const victim = getPlayer(candidate.victimId);
    if (!offender || !victim) return null;
    const event = {
      id: ++foulSequence,
      tick,
      offenderId: offender.id,
      offenderName: getPlayerDisplayName(offender, getSession(offender.id)),
      offenderTeamId: getTeamId(offender),
      victimId: victim.id,
      victimName: getPlayerDisplayName(victim, getSession(victim.id)),
      victimTeamId: getTeamId(victim),
      slideId: candidate.slideId,
      order: candidate.order,
      position: candidate.contactPosition
        ? { ...candidate.contactPosition }
        : copyVector(getDisc(victim.id)?.pos),
      offenderPosition: candidate.offenderPosition,
      victimPosition: candidate.victimPosition,
      offenderVelocity: candidate.offenderVelocity,
      victimVelocity: candidate.victimVelocity,
      relativeSpeed: candidate.relativeSpeed,
      impactSpeed: candidate.impactSpeed,
      impactSource: candidate.impactSource,
      source: "slide",
      decision,
      collision: candidate.collision,
      snapshot: candidate.snapshot,
    };
    if (goalTeam === event.victimTeamId) event.goalAdvantage = true;
    else lockPlayer(victim.id, isTeamAttacking(event));
    lastFoul = event;
    history.push(event);
    if (history.length > settings.historyLimit) {
      history.splice(0, history.length - settings.historyLimit);
    }
    // Advantage and the immediate whistle are mutually exclusive.
    if (!deferAnnouncement && !event.goalAdvantage) announceFoul(event);
    onFoul?.(event, () => announceFoul(event));
    // An attacking advantage releases the victim synchronously, before even
    // the first slowdown frame. Other fouls retain the normal stumble.
    if (locks.has(victim.id)) limitVictimSpeed(victim.id);
    return event;
  }

  function handleSlideStart(playerId) {
    if (!enabled()) return null;
    captureMotion();
    const slide = {
      id: ++slideSequence,
      playerId,
      ballIntervened: false,
      fouledVictims: new Set(),
      startedAtTick: tick,
    };
    slides.set(playerId, slide);
    return slide;
  }

  function handleSlideBallContact({ slidingPlayerId, source } = {}) {
    const slide = slides.get(slidingPlayerId);
    if (!slide) return false;
    if (slide.ballIntervened) return false;
    slide.ballTick = tick;
    slide.ballTime = source === 'kick' ? 0 : contactTime(
      refereeSnapshot?.players.find(p=>p.id===slidingPlayerId),refereeSnapshot?.ball);
    slide.ballIntervened = true;
    return true;
  }

  function handleSlidePlayerCollision(event = {}) {
    if (!enabled()) return null;
    const offender = getPlayer(event.slidingPlayerId);
    const victim = getPlayer(event.otherPlayerId);
    const offenderTeamId = getTeamId(offender);
    const victimTeamId = getTeamId(victim);
    const slide = slides.get(event.slidingPlayerId);
    if (paused || !slide || slide.resolved || !offender || !victim
      || isPlayerExcluded(offender.id) || isPlayerExcluded(victim.id)
      || ![TEAM.RED, TEAM.BLUE].includes(offenderTeamId)
      || ![TEAM.RED, TEAM.BLUE].includes(victimTeamId)
      || offenderTeamId === victimTeamId
      || slide.fouledVictims.has(victim.id)) return null;

    const expectedGeneration = generation;
    const expectedRoom = getRoom();
    const offenderDisc = getDisc(offender.id);
    const victimDisc = getDisc(victim.id);
    // Collision callback hizlari darbeyle coktan degismis olabilir. Onceki
    // fizik karesinin kaydini kullan; sahne/oyuncu degisince kayit gecersizdir.
    const offenderSample = motionSamples.get(offender.id);
    const victimSample = motionSamples.get(victim.id);
    const sampled = offenderSample?.disc === offenderDisc
      && victimSample?.disc === victimDisc
      && offenderSample.tick >= tick - 1 && victimSample.tick >= tick - 1;
    const offenderVelocity = (sampled ? offenderSample.speed : copyVector(offenderDisc?.speed))
      ?? { x: 0, y: 0 };
    const victimVelocity = (sampled ? victimSample.speed : copyVector(victimDisc?.speed))
      ?? { x: 0, y: 0 };
    const o = sampled && refereeSnapshot?.players.find(p=>p.id===offender.id);
    const v = sampled && refereeSnapshot?.players.find(p=>p.id===victim.id);
    const time = contactTime(o,v);
    const offenderPosition = time == null ? copyVector(offenderDisc?.pos) : at(o,time);
    const victimPosition = time == null ? copyVector(victimDisc?.pos) : at(v,time);
    if (!offenderPosition || !victimPosition || !(sampled ? offenderSample.speed : offenderDisc?.speed)
      || !(sampled ? victimSample.speed : victimDisc?.speed)) return null;
    const from = time == null && sampled ? offenderSample.position : offenderPosition;
    const to = time == null && sampled ? victimSample.position : victimPosition;
    const dx = (to?.x ?? 0) - (from?.x ?? 0);
    const dy = (to?.y ?? 0) - (from?.y ?? 0);
    const distance = Math.hypot(dx, dy);
    const impactSpeed = distance > 0 ? Math.max(0,
      ((offenderVelocity.x - victimVelocity.x) * dx
        + (offenderVelocity.y - victimVelocity.y) * dy) / distance,
    ) : 0;
    const decisionSnapshot = sampled
      && refereeSnapshotRoom === expectedRoom
      && refereeSnapshotTick >= tick - 1
      ? refereeSnapshot
      : captureRefereeSnapshot(expectedRoom, { isPlayerExcluded });
    const candidate = {
      // Card and advantage decisions must see the frame immediately before
      // native collision resolution. A heavy foul may already have stopped
      // or reversed the victim by the time this callback runs.
      time,
      snapshot: time == null ? decisionSnapshot : {
        ball: decisionSnapshot.ball?.pos && decisionSnapshot.ball.speed ? {...decisionSnapshot.ball,pos:at(decisionSnapshot.ball,time)} : decisionSnapshot.ball,
        players: decisionSnapshot.players.map(p=>p.speed && p.pos ? {...p,pos:at(p,time)} : p),
      },
      offenderId: offender.id,
      victimId: victim.id,
      offenderTeamId,
      victimTeamId,
      slideId: slide.id,
      tick,
      offenderPosition,
      victimPosition,
      contactPosition: offenderPosition && victimPosition
        ? {
            x: (offenderPosition.x + victimPosition.x) / 2,
            y: (offenderPosition.y + victimPosition.y) / 2,
          }
        : null,
      offenderVelocity,
      victimVelocity,
      relativeSpeed: Math.hypot(
        offenderVelocity.x - victimVelocity.x,
        offenderVelocity.y - victimVelocity.y,
      ),
      ballIntervened: false,
      impactSpeed,
      impactSource: sampled ? "previous_tick" : "collision_fallback",
      collision: event,
    };
    const batch = slide.batch ??= [];
    batch.push({candidate, victim, victimDisc});
    if (batch.length > 1) return candidate;
    const game = expectedRoom?.gameState, stadium = expectedRoom?.stadium;
    const resolve = goalTeam => {
      if (!pendingContacts.delete(resolve)) return;
      slide.batch = null;
      if (generation !== expectedGeneration || getRoom() !== expectedRoom || game !== expectedRoom?.gameState
        || stadium !== expectedRoom?.stadium || slides.get(offender.id) !== slide || slide.resolved
        || getDisc(offender.id) !== offenderDisc || isPlayerExcluded(offender.id)) return;
      batch.sort((a,b)=>(a.candidate.time ?? 1)-(b.candidate.time ?? 1) || a.victim.id-b.victim.id);
      const weight = {none:0,warning:1,yellow:2,red:3};
      let first, strongest;
      for (const item of batch) {
        const c = item.candidate;
        if (getDisc(c.victimId)!==item.victimDisc || isPlayerExcluded(c.victimId)
          || getTeamId(getPlayer(c.victimId))!==c.victimTeamId || slide.fouledVictims.has(c.victimId)) continue;
        if (slide.ballIntervened && (slide.ballTick < c.tick || (slide.ballTick === c.tick
          && (c.time == null || slide.ballTime == null || slide.ballTime-c.time <= 0.0001)))) continue;
        c.order = slide.ballIntervened ? 'playerFirst' : 'none';
        const decision = normalizeDecision(c);
        if (!decision.isFoul) continue;
        slide.fouledVictims.add(c.victimId);
        first ??= c;
        if (!strongest || weight[decision.sanction]>weight[strongest.sanction]) strongest = decision;
      }
      if (first) {
        slide.resolved = true;
        return commitFoul(first, strongest, goalTeam);
      }
    };
    pendingContacts.add(resolve);
    runAfterGameTick(() => resolve());
    return candidate;
  }

  function handleOperationReceived(type, message) {
    if (OperationType.SendInput === undefined || type !== OperationType.SendInput) {
      return true;
    }
    const playerId = message?.byId;
    const lock = locks.get(playerId);
    if (!lock || syntheticInputs.has(playerId)) return true;
    lock.rawInput = Number(message.input) & SEND_INPUT_MASK;
    return true;
  }

  function captureMotion() {
    const room = getRoom();
    for (const player of getPlayers(room)) {
      const disc = getDisc(player.id);
      const position = copyVector(disc?.pos);
      const speed = copyVector(disc?.speed);
      if (position && speed) motionSamples.set(player.id, { disc, position, speed, tick });
      else motionSamples.delete(player.id);
    }
    refereeSnapshot = captureRefereeSnapshot(room, { isPlayerExcluded });
    refereeSnapshotTick = tick;
    refereeSnapshotRoom = room;
  }

  function handleGameTick() {
    if (!settings.enabled || paused) return;
    tick += 1;
    for (const [playerId, lock] of locks) {
      if (!getPlayer(playerId)) {
        locks.delete(playerId);
        continue;
      }
      limitVictimSpeed(playerId);
      lock.remainingTicks -= 1;
      if (lock.remainingTicks <= 0) unlockPlayer(playerId, true);
    }
    if (!externalMotion && slides.size) captureMotion();
  }

  function handlePlayerLeave(playerOrId) {
    const playerId = typeof playerOrId === "object" ? playerOrId?.id : playerOrId;
    slides.delete(playerId);
    motionSamples.delete(playerId);
    unlockPlayer(playerId, false);
  }

  function handlePlayerTeamChange(playerId) {
    handlePlayerLeave(playerId);
  }

  function resetAll({ restoreInputs = true } = {}) {
    generation += 1;
    for (const playerId of [...locks.keys()]) unlockPlayer(playerId, restoreInputs);
    pendingContacts.clear();
    slides.clear();
    motionSamples.clear();
    refereeSnapshot = null;
    refereeSnapshotTick = -Infinity;
    refereeSnapshotRoom = null;
    paused = false;
  }

  function getState() {
    return {
      paused,
      tick,
      lastFoul,
      history: [...history],
      slides: new Map([...slides].map(([id, { batch, ...slide }]) => [id, {
        ...slide,
        fouledVictims: [...slide.fouledVictims],
      }])),
      locks: new Map([...locks].map(([id, lock]) => [id, { ...lock }])),
    };
  }

  return {
    settings,
    getState,
    isPlayerLocked: (playerId) => locks.has(playerId),
    releaseVictim: playerId => unlockPlayer(playerId),
    handleGameTick,
    captureMotion,
    hasPendingContact(a, b) {
      return Boolean(slides.get(a)?.batch?.some(item => item.victim.id === b)
        || slides.get(b)?.batch?.some(item => item.victim.id === a));
    },
    resolveForGoal(team) {
      let valid = true;
      for (const resolve of pendingContacts) {
        const event = resolve(team);
        if (event && !event.goalAdvantage) valid = false;
      }
      return valid;
    },
    sampleActiveSlides() {
      for (const slide of slides.values()) {
        if (!slide.resolved && isSliding(slide.playerId)) { captureMotion(); break; }
      }
    },
    replacePlayer(oldId, newId) {
      const { rebindPlayerMap, replacePlayerReferences } = require('../../room/players/player-transfer');
      const player = getRoom()?.getPlayer?.(newId);
      const disc = player?.disc ?? getRoom()?.getPlayerDisc?.(newId);
      for (const map of [slides, locks, motionSamples]) rebindPlayerMap(map, oldId, newId, player, disc);
      for (const slide of slides.values()) replacePlayerReferences(slide, oldId, newId);
      replacePlayerReferences(lastFoul, oldId, newId);
      replacePlayerReferences(refereeSnapshot, oldId, newId);
    },
    handleOperationReceived,
    handlePlayerLeave,
    handlePlayerTeamChange,
    handleSlideBallContact,
    handleSlidePlayerCollision,
    handleSlideStart,
    handleGamePauseChange: (value) => { paused = Boolean(value); },
    resetAll,
  };
}

module.exports = { SANCTIONS, createFoulSystem };
