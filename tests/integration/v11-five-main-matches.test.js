const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');
const { mirrorRoom } = require('../fixtures/mirror-room');
const pitch = require('../../config/rules/pitch.config');
const profiles = require('../../config/rules/position-profiles.config');
const { getLittleMatchSlots } = require('../../config/formations/little-match');
const slide = require('../../config/rules/slide.config');

// Scenario placements set up encounters; inputs, collisions, goals, timers,
// decisions and transitions still run through production callbacks and physics.
function scenario(f, little, events) {
  const client = mirrorRoom(f, { frameOrdered: true });
  const field = little ? require('../../config/rules/little-match.config').referee.field : pitch.field;
  const stats = { slides: 0, curves: 0, fouls: 0, goals: 0, replacements: 0, checks: 0, frames: 0 };
  const slideStart = f.config.matchDataSystem.handleSlideStart;
  f.config.matchDataSystem.handleSlideStart = function (...args) {
    stats.slides++; return slideStart.apply(this, args);
  };
  const check = () => { client.check(); stats.checks++; assert.deepEqual(f.errors, []); };
  async function steps(count, detailed = true) {
    if (detailed) for (let i = 0; i < count; i++) { await f.steps(1); stats.frames++; check(); }
    else { await f.steps(count); stats.frames += count; check(); }
  }
  const active = team => f.room.players.filter(p => p.disc && (!team || p.team.id === team)
    && !f.config.substitutionSystem.isWaiting(p.id));
  function place(id, pos) { f.room.setPlayerDiscProperties(id, { ...pos, xspeed: 0, yspeed: 0 }); }
  function park() {
    if (!little) {
      // Keep uninvolved players in their real role regions. Moving the whole
      // squad to one sideline for repeated staged encounters correctly trips
      // production positional discipline and is not realistic match setup.
      arrange();
      for (const p of active()) f.input(p.id, 0);
      return;
    }
    for (const [i, p] of active().entries()) {
      f.input(p.id, 0); place(p.id, { x: -850 + (i % 11) * 150, y: 420 + Math.floor(i / 11) * 90 });
    }
    f.room.setDiscProperties(0, { x: -800, y: -430, xspeed: 0, yspeed: 0, xgravity: 0, ygravity: 0 });
  }
  let pulse = 0;
  function arrange() {
    if (little) for (const team of [1, 2]) {
      const players = active(team), slots = getLittleMatchSlots(team, players.length);
      players.forEach((p, i) => place(p.id, slots[i].position));
    } else for (const a of f.flow.state.lineup.assignments) {
      if (!f.room.getPlayerDisc(a.playerId) || f.config.substitutionSystem.isWaiting(a.playerId)) continue;
      const p = profiles[a.slotKey], sign = a.teamId === 1 ? 1 : -1;
      place(a.playerId, { x: sign * p.x * 1600,
        y: sign * p.lane * 900 + (a.slotKey === 'dcl' ? -140 : a.slotKey === 'dcr' ? 140 : 0) });
    }
    for (const p of active()) f.input(p.id, pulse % 2 ? 16 : 0);
    pulse++;
    f.room.setDiscProperties(0, { x: -100, y: -100, xspeed: 0, yspeed: 0, xgravity: 0, ygravity: 0 });
  }
  async function idle(count) {
    while (count > 0 && !f.config.isMatchFinished() && !f.config.shootoutSystem.isActive()) {
      arrange(); const batch = Math.min(count, 300); await steps(batch, false); count -= batch;
    }
  }
  async function kickoff() {
    if (f.room.gameState.state !== 0) return;
    park(); const taker = active(1)[0];
    f.room.setDiscProperties(0, { x: 0, y: 0, xspeed: 0, yspeed: 0 });
    place(taker.id, { x: -24, y: 0 }); f.input(taker.id, 16);
    await steps(2); f.input(taker.id, 0);
    assert.equal(f.room.gameState.state, 1);
  }
  async function safeSlides(offender, victim) {
    park();
    const actors = active().filter(p => p.id !== offender && p.id !== victim
      && f.config.slideSystem.getCooldownRemainingSeconds(p.id) === 0).slice(0, 3);
    assert.equal(actors.length, 3);
    for (const [i, actor] of actors.entries()) {
      place(actor.id, { x: -200, y: -300 + i * 240 });
      f.room.setPlayerDiscProperties(actor.id, { xspeed: 1 }); f.input(actor.id, 24);
    }
    const before = stats.slides;
    await steps(Math.round(slide.holdSeconds * 60) + 1);
    assert.equal(stats.slides - before, 3, 'three real charged inputs launch three slides');
    for (const actor of actors) f.input(actor.id, 17);
    await steps(30);
    for (const actor of actors) f.input(actor.id, 0);
    await steps(170);
    assert.ok(actors.every(p => !f.config.slideSystem.isPlayerLocked(p.id)));
  }
  async function curve() {
    park(); const actor = active(1).find(p => !f.config.slideSystem.isPlayerLocked(p.id));
    f.input(actor.id, 8);
    const gap = f.room.getPlayerDisc(actor.id).radius + f.room.getBall().radius + 2;
    for (let i = 0; i < 65; i++) {
      const angle = i * .008;
      f.room.setDiscProperties(0, { x: 0, y: 0, xspeed: 0, yspeed: 0, xgravity: 0, ygravity: 0 });
      f.room.setPlayerDiscProperties(actor.id, { x: -gap * Math.cos(angle), y: -gap * Math.sin(angle),
        xspeed: Math.sin(angle), yspeed: -Math.cos(angle) });
      await steps(1);
    }
    assert.ok(f.config.ballCurveSystem.getState().players.get(actor.id).contactTicks >= 39);
    f.input(actor.id, 24); await steps(3); f.input(actor.id, 0);
    const spin = f.config.ballCurveSystem.getState().activeSpin;
    assert.ok(spin, 'actual kick after turn/contact opens spin');
    assert.ok(Math.hypot(spin.curveGravity.x, spin.curveGravity.y) > 0);
    stats.curves++;
    await steps(35);
  }
  async function foul(offenderId, victimId) {
    park(); const before = events.fouls.length;
    const lane = little ? -200 : 0;
    place(offenderId, { x: -350, y: lane });
    f.room.setPlayerDiscProperties(offenderId, { xspeed: 1 }); f.input(offenderId, 24);
    await steps(Math.round(slide.holdSeconds * 60));
    assert.ok(f.config.slideSystem.isPlayerLocked(offenderId), JSON.stringify({
      offenderId, cooldown: f.config.slideSystem.getCooldownRemainingSeconds(offenderId),
      input: f.room.getPlayer(offenderId)?.input,
      slide: f.config.slideSystem.getState().players.get(offenderId),
      restart: ['throwInSystem', 'cornerSystem', 'goalKickSystem', 'freeKickSystem', 'penaltySystem']
        .filter(key => f.config[key].isRestartActive()), phase: f.flow.state.phase,
      decisions: events.decisions.slice(-8).map(e => ({ type: e.type, playerId: e.playerId, sanction: e.sanction })),
      messages: f.messages.slice(-6),
    }));
    // The sliding disc hits the opposing player before reaching the ball.
    const offender = f.room.getPlayerDisc(offenderId);
    place(victimId, { x: offender.pos.x + 38, y: lane });
    f.room.setDiscProperties(0, { x: offender.pos.x + 65, y: lane - 25, xspeed: 0, yspeed: 0 });
    for (let i = 0; i < 14 && events.fouls.length === before; i++) await steps(1);
    f.input(offenderId, 0);
    assert.ok(events.fouls.length > before, 'native slide collision produces a referee-assessed foul');
    const event = events.fouls.at(-1);
    assert.equal(event.offenderId, offenderId); assert.equal(event.victimId, victimId);
    stats.fouls++;
    if (f.config.refereeSystem.getPendingFoul()) {
      // The ball actually leaves the touchline, forcing the advantage recall.
      f.room.setDiscProperties(0, { x: 0, y: field.top - 12, xspeed: 0, yspeed: -2 });
      await steps(2);
    }
    await steps(185);
    const restart = f.config.freeKickSystem.state.restart;
    assert.ok(restart, 'foul is followed by an actual free-kick restart');
    const taker = restart.victimId, ball = f.room.getBall();
    place(taker, { x: ball.pos.x - 24, y: ball.pos.y });
    f.input(taker, 0); await steps(1); f.input(taker, 16); await steps(2); f.input(taker, 0);
    assert.equal(f.config.freeKickSystem.isRestartActive(), false);
    await steps(15);
  }
  async function cycle(index) {
    await idle(35 * 60); await kickoff();
    const candidates = active(2).filter(p => f.config.slideSystem.getCooldownRemainingSeconds(p.id) === 0);
    const offender = candidates[index % candidates.length], victim = active(1)[0];
    assert.ok(offender && victim);
    console.log('STRESS CYCLE', little ? 'little' : 'main', index, 'offender', offender.id, 'victim', victim.id);
    await safeSlides(offender.id, victim.id);
    await curve(); await foul(offender.id, victim.id);
    assert.equal(f.flow.state.phase, little ? 'little_match' : 'match');
  }
  async function replacement(id) {
    const leaving = little ? active(2).at(-1)
      : f.room.getPlayer(f.flow.state.lineup.assignments.find(a => a.teamId === 2 && a.slotKey === 'dml').playerId);
    const expectedSlot = little ? null : f.flow.state.lineup.assignments.find(a => a.playerId === leaving.id).slotKey;
    f.room.kickPlayer(leaving.id); await f.settle(); check();
    await f.join(id); check();
    if (!little) {
      f.chat(f.flow.state.captains[2], String(id)); await f.settle(); check();
      assert.equal(f.flow.state.lineup.assignments.find(a => a.playerId === id)?.slotKey, expectedSlot);
      assert.equal(f.config.substitutionSystem.isWaiting(id), true);
    }
    // Touchline crossing opens the entry gate using normal production logic.
    const taker = active(1)[0]; park();
    f.room.setDiscProperties(0, { x: 0, y: field.top + 20, xspeed: 0, yspeed: 0 });
    place(taker.id, { x: 0, y: field.top + 44 });
    f.input(taker.id, 16); await steps(2); f.input(taker.id, 0);
    f.room.setDiscProperties(0, { x: 0, y: field.top - 12, xspeed: 0, yspeed: -2 });
    await steps(2);
    assert.ok(f.config.throwInSystem.state.restart);
    assert.equal(f.config.substitutionSystem.isWaiting(id), false);
    const team = f.config.throwInSystem.state.restart.teamId, thrower = active(team)[0];
    const ball = f.room.getBall().pos;
    place(thrower.id, { x: ball.x, y: ball.y - 24 }); f.input(thrower.id, 16);
    await steps(32); f.input(thrower.id, 0);
    assert.equal(f.config.throwInSystem.isRestartActive(), false);
    stats.replacements++;
  }
  async function goal(team) {
    await kickoff(); park();
    const sign = team === 1 ? 1 : -1, taker = active(team)[0];
    const x = (little ? 1043 : 1603) * sign;
    const before = f.room.gameState.redScore + f.room.gameState.blueScore;
    f.room.setDiscProperties(0, { x, y: 0, xspeed: 0, yspeed: 0, xgravity: 0, ygravity: 0 });
    place(taker.id, { x: x - sign * 25, y: 0 }); f.input(taker.id, 16);
    for (let i = 0; i < 20 && f.room.gameState.state !== 2; i++) await steps(1);
    f.input(taker.id, 0);
    assert.equal(f.room.gameState.redScore + f.room.gameState.blueScore, before + 1);
    stats.goals++;
    await steps(185);
  }
  return { stats, steps, idle, kickoff, cycle, replacement, goal, check, client, close: () => client.close() };
}

const simulationMatchCount = Number(process.env.V11_SIMULATION_MATCH_COUNT || 5);
assert.ok([2, 5].includes(simulationMatchCount), 'simulation supports two or five complete matches');
test(`V11 stress: ${simulationMatchCount} full main matches, player commands, career persistence and shootouts`, async t => {
  const events = { fouls: [], decisions: [] }, finished = [];
  const backend = require('../fixtures/supabase-account-backend').createSupabaseFixture();
  const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'v11-five-main-'));
  const f = createFullFlowRoom({ hostOperations: true, accountRepository: backend.repository,
    enableMatchResults: true, matchResultDirectory: directory,
    onFoul: e => events.fouls.push(e), onRefereeDecision: e => events.decisions.push(e),
    onMatchDataFinished: match => { if (match.reason === 'ended') finished.push(match); } });
  let s; t.after(async () => { s?.close(); await f.config.matchResultWriter.flush(); await f.close(); await fs.rm(directory,{recursive:true,force:true}); });
  await f.boot(22); await f.draft(); s = scenario(f, false, events);
  const duration = require('../../config/rules/match-flow.config').matchDurationMinutes * 60;
  let regulationTicks = null;
  const clock = f.config.matchClockSystem, tick = clock.handleGameTick;
  clock.handleGameTick = function (...args) {
    const result = tick.apply(this, args);
    // A five-second batch can include the shootout map transition, which
    // resets the clock. Capture the completed regulation before that reset.
    if (clock.state.finished) regulationTicks ??= clock.state.realTicks;
    return result;
  };
  const commands = ['!bonservis','!market','!topbonservis','!yukselenler','!dusenler','!rekor',
    '!form','!kart','!kariyer','!yardim'];
  let commandCount = 0;
  async function exerciseCommands(round,stage) {
    const players = f.room.players.filter(p => f.config.playerSessions.get(p.id)?.login);
    for (const [index,command] of commands.entries()) {
      const p=players[(index+round)%players.length], before=f.messages.length;
      f.chat(p.id,command);
      for(let i=0;i<100&&!f.messages.slice(before).some(m=>m.id===p.id);i++)await f.settle();
      const replies=f.messages.slice(before).filter(m=>m.id===p.id);
      assert.ok(replies.length, command+' returned no output at '+stage);
      assert.ok(!replies.some(m=>/Kariyer bilgisi kaydedilemedi|Kariyer servisi kullanılamıyor/.test(m.text)),command);
      commandCount++;
    }
    const a=players[0],b=players[1],before=f.messages.length;
    f.chat(a.id,'!karsilastir '+f.config.playerSessions.get(a.id).name+' | '+f.config.playerSessions.get(b.id).name);
    for(let i=0;i<100&&!f.messages.slice(before).some(m=>m.id===a.id);i++)await f.settle();
    assert.ok(f.messages.slice(before).some(m=>m.text.includes('UFEG COMPARE')),JSON.stringify({names:[a.name,b.name],replies:f.messages.slice(before)}));
    commandCount++;
    s.check();
  }
  for (let round = 1; round <= simulationMatchCount; round++) {
    regulationTicks = null;
    const before = { ...s.stats };
    await s.kickoff();
    await exerciseCommands(round,"kickoff");
    for (let cycle = 0; cycle < 4; cycle++) {
      await s.cycle(cycle);
      if (cycle === 1) { await s.replacement(22 + round); await exerciseCommands(round,"replacement"); }
      if (cycle < 3 || round % 2 === 0) await s.goal(cycle % 2 + 1);
    }
    for (let i = 0; i < duration / 5 + 10 && regulationTicks == null; i++) {
      await s.kickoff(); await s.idle(300);
    }
    assert.ok(regulationTicks >= duration * 60);
    if (round % 2 === 0) {
      await f.advance(1001); s.check();
      const series = f.config.shootoutSystem;
      assert.equal(series.isActive(), true);
      assert.equal(finished.length, round - 1);
      await exerciseCommands(round,"shootout");
      const frozen = new Map(f.config.matchData.list().map(p => [p.playerId,
        { time: structuredClone(p.time), slots: structuredClone(p.extra.slotTicks), goals: p.stats.goals }]));
      const used = { 1: new Set(), 2: new Set() };
      for (let kick = 1; kick <= 11; kick++) for (const team of [1, 2]) {
        const attempt = series.state.current;
        assert.equal(attempt.teamId, team); assert.equal(attempt.number, kick);
        assert.equal(used[team].has(attempt.taker.playerId), false); used[team].add(attempt.taker.playerId);
        if (kick === 11) assert.equal(attempt.taker.role, 'goalkeeper');
        const scored = kick < 11 || team === 1;
        f.room.setPlayerDiscProperties(attempt.keeper.playerId, { x: 455, y: 300, xspeed: 0, yspeed: 0 });
        f.room.setDiscProperties(0, scored ? { x: 445, y: 0, xspeed: 7, yspeed: 0 }
          : { x: 330, y: -70, xspeed: 0, yspeed: -5 });
        await s.steps(10);
        assert.equal(attempt.status, 'resolved');
        if (kick === 11 && team === 2) await s.steps(220);
        else { await f.advance(2001); await f.advance(1001); s.check(); }
      }
      assert.deepEqual(series.state.score, { red: 11, blue: 10 });
      assert.equal(series.state.status, 'finished'); assert.equal(series.state.history.length, 22);
      for (const p of finished.at(-1).players) {
        const original = frozen.get(p.playerId);
        assert.deepEqual(p.time, original.time); assert.deepEqual(p.extra.slotTicks, original.slots);
        assert.equal(p.stats.goals, original.goals);
      }
    }
    assert.equal(finished.length, round);
    const match = finished.at(-1);
    assert.deepEqual(match.score, round % 2 === 1 ? { red: 2, blue: 1 } : { red: 2, blue: 2 });
    assert.equal(match.winningTeamId, 1);
    assert.ok(match.players.every(p => Number.isFinite(p.rating)));
    assert.ok(s.stats.slides - before.slides >= 16);
    assert.equal(s.stats.curves - before.curves, 4); assert.equal(s.stats.fouls - before.fouls, 4);
    await f.config.matchResultWriter.flush();
    const receipts=Object.values(backend.root.careerResults||{}).filter(r=>r.matchId===match.matchId);
    assert.ok(receipts.length>=22,'all main participants have durable career receipts');
    for(const receipt of receipts) {
      const career=backend.root.users[receipt.uid].profile.career;
      assert.equal(career.activeBadge,undefined);assert.equal(career.achievements,undefined);
      assert.ok(Number.isFinite(career.marketValue));
    }
    const saved=JSON.stringify(backend.root.users);
    await f.config.matchResultWriter.enqueue(match);await f.config.matchResultWriter.flush();
    assert.equal(JSON.stringify(backend.root.users),saved,'replayed result changes no SP/XP/career');
    await exerciseCommands(round,"post-match");
    const result = { commands: commandCount, receipts: receipts.length, mode: 'main', match: round, seconds: duration, score: match.score,
      shootout: match.shootout?.score ?? null,
      ...Object.fromEntries(Object.entries(s.stats).map(([key, value]) => [key, value - before[key]])) };
    t.diagnostic(JSON.stringify(result)); console.log('STRESS MATCH', JSON.stringify(result));
    if (round < simulationMatchCount) {
      await f.advance(5001); await f.advance(1001); s.check(); await f.draft(); s.check();
    }
  }
  assert.deepEqual(f.errors, []);
});
