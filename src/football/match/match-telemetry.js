const defaults = require('../../../config/rules/match-telemetry.config');
const expectedGoalsDefaults = require('../../../config/rules/expected-goals.config');
const { calculateExpectedGoals } = require('./expected-goals');
const vec = v => v && Number.isFinite(v.x) && Number.isFinite(v.y) ? { x: v.x, y: v.y } : null;
const dist = (a, b) => a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
const team = p => typeof p?.team === 'object' ? p.team.id : p?.team;

// Whitelisted snapshots deliberately exclude auth, conn, passwords and account profiles.
function createMatchTelemetry({ getRoom, getSession, getRoles, getTick, config = {},
  getBall = () => getRoom()?.getBall?.() }) {
  const settings = { ...defaults, ...config };
  const expectedGoalsSettings = { ...expectedGoalsDefaults, ...config.expectedGoals };
  let data, flight, lastTouch, pendingKick, lastBall, nextRestart, seq, observedBall;
  let pendingAssist;
  let pendingSave;
  const slideWindows = new Map();
  const people = () => getRoom()?.players ?? getRoom()?.getPlayerList?.() ?? [];
  const disc = p => p?.disc ?? getRoom()?.getPlayerDisc?.(p?.id);
  function targetGoal(direction) {
    const goals = getRoom()?.stadium?.goals ?? [];
    const goal = goals.find(g => team(g) === (direction === 1 ? 2 : 1));
    if (goal && Number.isFinite(goal.p0?.x) && Number.isFinite(goal.p1?.x)) {
      return { x: (goal.p0.x + goal.p1.x) / 2,
        minY: Math.min(goal.p0.y, goal.p1.y), maxY: Math.max(goal.p0.y, goal.p1.y) };
    }
    return { x: direction * settings.goalX, minY: -settings.goalHalfWidth, maxY: settings.goalHalfWidth };
  }
  function snapshot() {
    const ball = getBall();
    return {
      gameTime: getRoom()?.gameState?.timeElapsed ?? null,
      gameState: getRoom()?.gameState?.state ?? null,
      ball: { position: vec(ball?.pos), velocity: vec(ball?.speed), gravity: vec(ball?.gravity),
        radius: ball?.radius ?? null, damping: ball?.damping ?? null, invMass: ball?.invMass ?? null },
      players: people().filter(p => [1, 2].includes(team(p))).map(p => {
        const d = disc(p), session = getSession(p.id);
        return { id: p.id, uid: session?.uid ?? null, name: session?.name ?? p.name,
          teamId: team(p), role: getRoles(p)?.primaryPosition ?? '',
          isGoalkeeper: Boolean(getRoles(p)?.isGoalkeeper), isCaptain: Boolean(getRoles(p)?.isCaptain),
          waitingSubstitute: Boolean(getRoles(p)?.isWaiting),
          position: vec(d?.pos), velocity: vec(d?.speed), radius: d?.radius ?? null,
          input: Number.isInteger(p.input) ? p.input : null };
      }),
    };
  }
  function event(type, details = {}, withSnapshot = true) {
    if (!data || !settings.enabled) return null;
    const entry = { id: ++seq, at: Date.now(), tick: getTick(), seconds: getTick() / settings.ticksPerSecond,
      type, ...details, ...(withSnapshot ? { snapshot: snapshot() } : {}) };
    if (data.events.length < settings.maxEvents) data.events.push(entry);
    else data.dropped.events++;
    const playerId = details.playerId;
    function count(id, key) {
      if (id == null) return;
      const metrics = data.playerMetrics[id] ??= { uid: getSession(id)?.uid ?? null, counters: {} };
      metrics.counters[key] = (metrics.counters[key] || 0) + 1;
    }
    if (['kick', 'slide_start', 'slide_ball_contact', 'slide_recovery', 'tackle', 'interception', 'recovery'].includes(type)) count(playerId, type);
    if (type === 'foul') { count(details.offenderId, 'foulsCommitted'); count(details.victimId, 'foulsSuffered'); }
    if (type === 'ball_release' && details.classification === 'shot_candidate') count(playerId, 'estimatedShots');
    if (type === 'pass_result' && details.counted) {
      count(playerId, 'passes');
      if (details.completed) {
        count(playerId, 'completedPasses'); count(details.receiverId, 'passesReceived');
        const key = `${playerId}:${details.receiverId}`;
        const edge = data.passNetwork[key] ??= { fromId: playerId, fromUid: details.uid,
          toId: details.receiverId, toUid: details.receiverUid, count: 0, totalDistance: 0 };
        edge.count++; edge.totalDistance += details.distance;
      }
    }
    return entry;
  }
  function resolve(outcome, receiver = null, endPosition = null) {
    if (!flight) return;
    const p = receiver && people().find(p => p.id === receiver);
    const end = endPosition ?? vec(getBall()?.pos);
    const finalStep = dist(lastBall, end);
    if (finalStep < 100) flight.path += finalStep;
    const valid = !['same_player_new_kick', 'match_ended'].includes(outcome) && flight.path >= settings.minPassPath
      && (!p || dist(disc(p)?.pos, flight.origin) >= settings.minReceiverDistance);
    const completed = !flight.shot && valid && outcome === 'teammate_touch';
    const resolvedEvent = event(flight.shot ? 'shot_result' : 'pass_result', {
      launchEventId: flight.eventId, playerId: flight.id, receiverId: receiver,
      uid: flight.uid,
      receiverUid: receiver == null ? null : getSession(receiver)?.uid ?? null,
      outcome: flight.shot ? outcome : valid ? outcome : 'excluded_short_or_contested',
      counted: flight.shot || valid, pathLength: flight.path, end,
      distance: dist(flight.origin, end), durationTicks: getTick() - flight.tick,
      completed,
      shotOutcome: !flight.shot ? null : outcome === 'opponent_touch'
        ? getRoles(p)?.isGoalkeeper ? 'save_candidate' : 'block_candidate'
        : outcome === 'teammate_touch' ? 'deflection' : outcome,
      lengthClass: flight.path <= settings.shortPassDistance ? 'short'
        : flight.path > settings.longPassDistance ? 'long' : 'medium',
    });
    if (resolvedEvent?.shotOutcome === 'save_candidate') {
      pendingSave = { event: resolvedEvent, goalkeeperId: receiver, teamId: team(p) };
    }
    if (completed) {
      pendingAssist = {
        passerId: flight.id,
        passerUid: flight.uid,
        receiverId: receiver,
        tick: getTick(),
        passEventId: resolvedEvent?.id ?? null,
      };
    } else if (!flight.shot) {
      pendingAssist = null;
    }
    flight = null;
  }
  // Transparent, versioned prediction: damping + current gravity, no hypothetical collisions.
  function predictShot(ball, direction) {
    if (!ball?.pos || !ball?.speed || ball.speed.x * direction <= 0) return null;
    let x = ball.pos.x, y = ball.pos.y, vx = ball.speed.x, vy = ball.speed.y;
    const goal = targetGoal(direction);
    const damping = Number.isFinite(ball.damping) ? ball.damping : 0.99;
    for (let i = 0; i < 600; i++) {
      const px = x, py = y;
      x += vx; y += vy;
      vx = (vx + (ball.gravity?.x || 0)) * damping;
      vy = (vy + (ball.gravity?.y || 0)) * damping;
      if (x * direction >= goal.x * direction) {
        const crossingY = py + (y - py) * (goal.x - px) / (x - px);
        return crossingY >= goal.minY - settings.shotMargin && crossingY <= goal.maxY + settings.shotMargin
          ? { crossingY, onTarget: crossingY >= goal.minY && crossingY <= goal.maxY, predictedTicks: i + 1 } : null;
      }
      if (Math.hypot(vx, vy) < 0.05 && !ball.gravity?.x && !ball.gravity?.y) break;
    }
    return null;
  }
  function launch(id, kind, kickEventId = null, launchBall = getBall()) {
    const p = people().find(p => p.id === id), ball = launchBall;
    if (!p || !ball?.pos || !ball.speed || ![1, 2].includes(team(p))) return;
    const speed = Math.hypot(ball.speed.x, ball.speed.y);
    if (speed < settings.minPassSpeed) return;
    const direction = team(p) === 1 ? 1 : -1;
    const prediction = predictShot(ball, direction);
    const pressure = people().filter(other => [1, 2].includes(team(other)) && team(other) !== team(p)
      && disc(other)?.pos && disc(p)?.pos
      && dist(disc(other).pos, disc(p).pos) < settings.pressureRadius).map(other => other.id);
    const roster = people().filter(other => [1, 2].includes(team(other))).map(other => ({
      id: other.id,
      teamId: team(other),
      isGoalkeeper: Boolean(getRoles(other)?.isGoalkeeper),
      position: vec(disc(other)?.pos),
      radius: disc(other)?.radius ?? 15,
    }));
    const expectedGoals = prediction ? calculateExpectedGoals({
      origin: vec(ball.pos),
      goal: targetGoal(direction),
      crossingY: prediction.crossingY,
      speed,
      shooterId: id,
      shooterTeamId: team(p),
      players: roster,
      underPressure: pressure.length > 0,
      restart: nextRestart,
    }, expectedGoalsSettings) : null;
    const assisted = prediction && pendingAssist?.receiverId === id
      && getTick() - pendingAssist.tick <= expectedGoalsSettings.assistWindowTicks
      ? pendingAssist : null;
    const entry = event('ball_release', { playerId: id, uid: getSession(id)?.uid ?? null,
      kind, kickEventId, speed, direction: Math.atan2(ball.speed.y, ball.speed.x),
      classification: prediction ? 'shot_candidate' : 'pass_candidate', prediction,
      expectedGoals: expectedGoals?.value ?? null,
      expectedGoalsModel: expectedGoals,
      assistedById: assisted?.passerId ?? null,
      assistedByUid: assisted?.passerUid ?? null,
      sourcePassEventId: assisted?.passEventId ?? null,
      underPressure: pressure.length > 0, nearbyOpponents: pressure,
      restart: nextRestart ?? null, firstTouch: lastTouch?.id === id && lastTouch.receivedFromTeammate
        && getTick() - lastTouch.tick <= 5,
      longRange: Math.abs(direction * settings.goalX - ball.pos.x) > settings.longPassDistance,
      forward: ball.speed.x * direction > 0,
      clearanceCandidate: ball.pos.x * direction < -settings.defensiveThirdX && speed >= 4,
      crossCandidate: Math.abs(ball.pos.y) > settings.wideChannelY && ball.pos.x * direction > 0
        && ball.speed.x * direction > 0 && ball.speed.y * ball.pos.y < 0 });
    flight = { id, teamId: team(p), tick: getTick(), origin: vec(ball.pos), path: 0,
      uid: getSession(id)?.uid ?? null, shot: Boolean(prediction), eventId: entry?.id ?? null };
    nextRestart = null;
    if (prediction || pendingAssist?.receiverId === id || pendingAssist) pendingAssist = null;
    lastBall = vec(ball.pos);
  }
  return {
    begin() {
      data = { schemaVersion: 2, classifierVersion: 'geometric-xg-v1', settings: {
        ...settings, expectedGoals: { ...expectedGoalsSettings },
      },
        map: { name: getRoom()?.stadium?.name ?? null, width: getRoom()?.stadium?.width ?? null,
          height: getRoom()?.stadium?.height ?? null,
          redTarget: targetGoal(1), blueTarget: targetGoal(-1) },
        provenance: { goals: 'native_team_goal', assists: 'existing_last_touch_tracker',
          shots: 'damping_gravity_projection_without_collisions', defense: 'touch_heuristics',
          expectedGoals: 'distance_angle_speed_pressure_blockers_goalkeeper_geometric_model',
          expectedAssists: 'xg_of_receivers_next_shot_after_completed_pass' },
        events: [], frames: [], playerMetrics: {}, passNetwork: {}, dropped: { events: 0, frames: 0 } };
      flight = lastTouch = pendingKick = lastBall = nextRestart = observedBall = pendingAssist = pendingSave = null; seq = 0;
      slideWindows.clear();
      event('match_start');
    },
    event,
    getSnapshot() { return data ? JSON.parse(JSON.stringify(data)) : null; },
    getRatingSnapshot() {
      if (!data) return null;
      // Ratings consume counters and these outcomes only. Full event roster
      // snapshots and periodic physics frames remain in the recorded report.
      const events = data.events.filter(event =>
        (event.type === 'ball_release' && event.classification === 'shot_candidate')
        || (event.type === 'pass_result' && event.counted && !event.completed)
        || (event.type === 'shot_result' && event.shotOutcome === 'save_candidate'))
        .map(({ type, playerId, classification, prediction, expectedGoals, assistedById,
          assistedByUid, counted, completed, receiverId, shotOutcome }) => ({
          type, playerId, classification, prediction: { onTarget: prediction?.onTarget },
          expectedGoals, assistedById, assistedByUid, counted, completed, receiverId, shotOutcome,
        }));
      return JSON.parse(JSON.stringify({ playerMetrics: data.playerMetrics, events }));
    },
    replacePlayer(oldId, newId) {
      const { replaceMapKey, replacePlayerReferences } = require('../../room/players/player-transfer');
      for (const value of [flight, lastTouch, pendingKick]) if (value?.id === oldId) value.id = newId;
      for (const value of [flight, pendingAssist, pendingSave]) replacePlayerReferences(value, oldId, newId);
      replaceMapKey(slideWindows, oldId, newId);
      if (data?.playerMetrics[oldId]) {
        data.playerMetrics[newId] = data.playerMetrics[oldId];
        delete data.playerMetrics[oldId];
      }
    },
    observeBall() {
      if (data) observedBall = { tick: getTick(), position: vec(getBall()?.pos) };
    },
    slide(id) { slideWindows.set(id, getTick() + 45); event('slide_start', { playerId: id }); },
    touch(id, kind, fresh = true) {
      if (!data || !settings.enabled) return;
      // A subsequent player touch/new kick separates a saved shot from the
      // next action. Repeated passive keeper contacts are still the same shot.
      if (pendingSave && (id !== pendingSave.goalkeeperId || kind === 'kick')) pendingSave = null;
      const previous = lastTouch;
      const previousFlight = flight;
      const player = people().find(p => p.id === id);
      const previousPlayer = previous && people().find(p => p.id === previous.id);
      const opposition = previousPlayer && team(previousPlayer) !== team(player);
      if (previous?.id !== id && fresh) {
        if (slideWindows.get(id) >= getTick() && (!previousPlayer || opposition)) {
          event('slide_recovery', { playerId: id, previousPlayerId: previous?.id ?? null });
          slideWindows.delete(id);
        }
        if ((flight && flight.teamId !== team(player)) || opposition) {
          const ball = getBall();
          const tackle = previousPlayer && getTick() - previous.tick <= 20
            && dist(disc(previousPlayer)?.pos, ball?.pos) < 45;
          event(tackle ? 'tackle' : flight && !flight.shot ? 'interception' : 'recovery',
            { playerId: id, previousPlayerId: previous?.id ?? null, inferred: true });
        }
      }
      if (flight && flight.id !== id) {
        const p = people().find(p => p.id === id);
        resolve(team(p) === flight.teamId ? 'teammate_touch' : 'opponent_touch', id);
      }
      if (pendingAssist && pendingAssist.receiverId !== id) pendingAssist = null;
      if (fresh || kind === 'kick') event('ball_touch', { playerId: id, kind });
      if (lastTouch?.id !== id) lastTouch = { id, tick: getTick(),
        receivedFromTeammate: Boolean((previousPlayer && team(previousPlayer) === team(player))
          || (previousFlight && previousFlight.id !== id && previousFlight.teamId === team(player))) };
      if (kind === 'kick') {
        // A keeper may save and clear with one native kick callback.
        pendingSave = null;
        if (flight) resolve('same_player_new_kick');
        const e = event('kick', { playerId: id });
        pendingKick = { id, tick: getTick(), eventId: e?.id ?? null,
          origin: vec(getBall()?.pos) };
      }
    },
    tick(inPlay) {
      if (!data || !settings.enabled) return;
      if (getTick() % settings.frameEveryTicks === 0) {
        if (data.frames.length < settings.maxFrames) data.frames.push({ tick: getTick(), inPlay, ...snapshot() });
        else data.dropped.frames++;
      }
      if (pendingKick && getTick() > pendingKick.tick) {
        launch(pendingKick.id, 'kick', pendingKick.eventId); pendingKick = null;
        lastTouch = null;
      }
      const ball = getBall();
      if (!pendingKick && !flight && lastTouch && inPlay) {
        const p = people().find(p => p.id === lastTouch.id), d = disc(p);
        if (d?.pos && ball?.pos && dist(d.pos, ball.pos) > (d.radius || 15) + (ball.radius || 8) + 5) {
          launch(lastTouch.id, 'contact_release');
          // One inferred release per possession; subsequent empty ticks cannot create extra passes.
          lastTouch = null;
        }
      }
      if (flight && ball?.pos) {
        const step = dist(lastBall, ball.pos);
        if (step < 100) flight.path += step;
        if (flight.shot && getTick() - flight.tick > settings.shotTimeoutTicks) resolve('timeout');
      }
      lastBall = vec(ball?.pos);
    },
    handleBallPlacement() {
      // Discard an interrupted flight, not its earned metrics. A pending kick
      // must not be launched from the newly teleported ball on the next tick.
      flight = pendingKick = lastTouch = lastBall = pendingAssist = pendingSave = observedBall = null;
      nextRestart = null;
      event('admin_ball_center');
    },
    stoppage(kind, details = {}) {
      if (kind === 'goal' && pendingSave && details.teamId !== pendingSave.teamId) {
        pendingSave.event.shotOutcome = 'goal_deflection';
        pendingSave.event.saveCancelledByGoal = true;
      }
      pendingSave = null;
      const exitPosition = kind === 'goal' ? vec(getBall()?.pos)
        : observedBall?.position ?? lastBall;
      if (kind === 'goal' && pendingKick) {
        // A close-range native kick may score before the next tick. Preserve
        // its launch point rather than predicting a shot from beyond the line.
        const ball = getBall();
        launch(pendingKick.id, 'kick', pendingKick.eventId,
          { pos: pendingKick.origin, speed: vec(ball?.speed),
            gravity: vec(ball?.gravity), damping: ball?.damping });
      }
      resolve(kind === 'goal' ? 'goal' : 'stoppage', null, exitPosition);
      pendingKick = lastTouch = lastBall = pendingAssist = null;
      nextRestart = kind;
      event('stoppage', { kind, exitPosition, ...details });
    },
    finish(reason) {
      if (!data) return null;
      resolve('match_ended'); event('match_end', { reason });
      const result = data; data = null; return result;
    },
  };
}

module.exports = { createMatchTelemetry };
