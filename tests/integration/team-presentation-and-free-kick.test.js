const test = require('node:test');
const assert = require('node:assert/strict');
const { OperationType } = require('node-haxball')();
const { createFullFlowRoom } = require('../fixtures/full-flow-room');
const slideConfig = require('../../config/rules/slide.config');

test('formation completion announces both formations and match entry privately explains every role', async t => {
  const f = createFullFlowRoom(); t.after(() => f.close());
  await f.boot(22); f.messages.length = 0;
  f.config.playerSessions.get(2).language = 'en';
  f.config.playerSessions.get(21).language = 'en';
  await f.draft();
  const lineup = f.flow.state.lineup;
  for (const p of f.room.players) {
    const notices = f.messages.filter(m => m.id === p.id);
    const en = f.config.playerSessions.get(p.id).language === 'en';
    assert.equal(notices.filter(m => m.text === (en ? '🔴 Red team · 4-2-3-1' : '🔴 Kırmızı takım · 4-2-3-1')).length, 1);
    assert.equal(notices.filter(m => m.text === (en ? '🔵 Blue team · 4-2-3-1' : '🔵 Mavi takım · 4-2-3-1')).length, 1);
    const assignment = lineup.assignments.find(a => a.playerId === p.id);
    if (!assignment) {
      assert.ok(!notices.some(m => m.text.includes('Takım dizilişiniz:') || m.text.includes('Your team formation:')));
      continue;
    }
    const avatar = assignment.teamId === 1 ? '🔴' : '🔵';
    const names = {
      gk: ['Kaleci', 'goalkeeper'], dl: ['Sol bek', 'left back'], dr: ['Sağ bek', 'right back'],
      dcl: ['Sol stoper', 'left centre-back'], dcr: ['Sağ stoper', 'right centre-back'],
      dml: ['Sol ön libero', 'left defensive midfielder'], dmr: ['Sağ ön libero', 'right defensive midfielder'],
      ml: ['Sol kanat', 'left winger'], mc: ['Ofansif orta saha', 'attacking midfielder'],
      mr: ['Sağ kanat', 'right winger'], st: ['Forvet', 'striker'],
    };
    const [position, englishPosition] = names[assignment.slotKey];
    assert.ok(notices.some(m => m.text === (en ? `${avatar} Your formation · 4-2-3-1` : `${avatar} Dizilişin · 4-2-3-1`)));
    assert.ok(notices.some(m => m.text === (en ? `${avatar} Your position: ${englishPosition}` : `${avatar} Mevkin: ${position}`)));
  }
  assert.deepEqual(f.errors, []);
});

test('a free kick preserves an active goalkeeper slide and its cooldown instead of repositioning it', async t => {
  let clock = 1000;
  const f = createFullFlowRoom({ slideNow: () => clock }); t.after(() => f.close());
  await f.boot(); await f.draft(); await f.kickOff();
  const keeper = f.flow.state.lineup.assignments.find(a => a.teamId === 2 && a.role === 'goalkeeper').playerId;
  const taker = f.room.players.find(p => p.team.id === 1).id;
  for (const p of f.room.players) f.room.setPlayerDiscProperties(p.id, { x: 0, y: p.id * 30 + 100, xspeed: 0, yspeed: 0 });
  f.room.setDiscProperties(0, { x: -600, y: -400, xspeed: 0, yspeed: 0 });
  f.room.setPlayerDiscProperties(keeper, { x: 0, y: 0, xspeed: 1, yspeed: 0 });
  f.input(keeper, 24);
  await f.steps(Math.round(slideConfig.holdSeconds * 60));
  assert.equal(f.config.slideSystem.isPlayerLocked(keeper), true);
  assert.equal(f.config.slideSystem.getCooldownRemainingSeconds(keeper), slideConfig.cooldownSeconds);
  f.config.freeKickSystem.handleFoul({ victimId: taker, victimTeamId: 1, position: { x: 880, y: 0 } });
  assert.equal(f.config.slideSystem.isPlayerLocked(keeper), true);
  assert.equal(f.config.slideSystem.getCooldownRemainingSeconds(keeper), slideConfig.cooldownSeconds);
  await f.steps(180);
  const d = f.room.getPlayerDisc(keeper);
  assert.equal(f.config.slideSystem.isPlayerLocked(keeper), false);
  assert.ok(Number.isFinite(d.pos.x) && Number.isFinite(d.pos.y));
  assert.equal(f.config.freeKickSystem.isRepositioning(keeper), false);
  assert.deepEqual(f.errors, []);
});

for (const attackingTeam of [1, 2]) test(`native team ${attackingTeam} free kick keeps its wall and moves only the defending keeper`, async t => {
  const f = createFullFlowRoom(); t.after(() => f.close());
  await f.boot(14); await f.draft(); await f.kickOff();
  const defense = f.flow.state.lineup.assignments.filter(a => a.teamId === 3 - attackingTeam);
  const keeper = defense.find(a => a.role === 'goalkeeper');
  const wall = defense.filter(a => ['forward', 'midfielder'].includes(a.role));
  const direction = attackingTeam === 1 ? 1 : -1;
  for (const p of f.room.players) f.room.setPlayerDiscProperties(p.id, { x: 0, y: p.id * 30 - 300, xspeed: 0, yspeed: 0 });
  f.room.setPlayerDiscProperties(keeper.playerId, { x: direction * 1150, y: 80, xspeed: 0, yspeed: 0 });
  const moving = [keeper].map(a => ({ id: a.playerId,
    x: f.room.getPlayerDisc(a.playerId).pos.x,
    cMask: f.room.getPlayerDisc(a.playerId).cMask,
    damping: f.room.getPlayerDisc(a.playerId).damping }));
  const taker = f.room.players.find(p => p.team.id === attackingTeam).id;
  const stationary = f.room.players.filter(p => p.id !== keeper.playerId && p.id !== taker
    && !wall.some(a => a.playerId === p.id)).map(p => ({ id: p.id,
      pos: { ...p.disc.pos }, cMask: p.disc.cMask, damping: p.disc.damping }));
  const fk = f.config.freeKickSystem;
  const event = fk.handleFoul({ victimId: taker, victimTeamId: attackingTeam, position: { x: direction * 880, y: 0 } });
  assert.deepEqual(new Set(event.wallPlayerIds), new Set(wall.map(a => a.playerId)));
  for (const p of stationary) {
    assert.equal(fk.isRepositioning(p.id), false, 'outfield players and the attacking keeper are not moved');
    assert.deepEqual({ ...f.room.getPlayerDisc(p.id).pos }, p.pos);
    assert.equal(f.room.getPlayerDisc(p.id).cMask, p.cMask);
    const operation = { byId: p.id, input: 8 };
    fk.handleOperationReceived(OperationType.SendInput, operation);
    assert.equal(operation.input, 8, 'their movement input is not locked by keeper placement');
  }
  for (const p of moving) {
    assert.ok(Math.abs(f.room.getPlayerDisc(p.id).pos.x - p.x) < 10, 'award starts a short flight without teleporting to the goal');
    assert.equal(f.room.getPlayerDisc(p.id).cMask, 0);
    assert.equal(fk.isRepositioning(p.id), true);
  }
  await f.steps(10);
  for (const p of moving) assert.notEqual(f.room.getPlayerDisc(p.id).pos.x, p.x);
  await f.steps(42);
  for (const p of moving) {
    const d = f.room.getPlayerDisc(p.id);
    assert.equal(fk.isRepositioning(p.id), false);
    assert.equal(d.cMask, p.cMask);
    assert.equal(d.damping, p.damping);
    assert.ok(Math.abs(d.pos.x - direction * 1575) < 1);
    assert.ok(Math.hypot(d.speed.x, d.speed.y) < 0.01);
  }
  for (const p of stationary) assert.ok(Math.hypot(f.room.getPlayerDisc(p.id).pos.x - p.pos.x,
    f.room.getPlayerDisc(p.id).pos.y - p.pos.y) < 0.01, 'non-wall players stay where they were');
  assert.ok(Math.abs(f.room.getBall().pos.x - direction * 880) < 0.01);
  assert.equal(fk.isRestartActive(), true);
  fk.resetAll();
  assert.deepEqual(f.errors, []);
});

test('early free-kick release cleans up the moving goalkeeper before open play', async t => {
  const f = createFullFlowRoom(); t.after(() => f.close());
  await f.boot(); await f.draft(); await f.kickOff();
  const keeper = f.flow.state.lineup.assignments.find(a => a.teamId === 2 && a.role === 'goalkeeper').playerId;
  const original = f.room.getPlayerDisc(keeper).cMask;
  const taker = f.room.players.find(p => p.team.id === 1).id;
  const fk = f.config.freeKickSystem;
  fk.handleFoul({ victimId: taker, victimTeamId: 1, position: { x: 880, y: 0 } });
  await f.steps(2);
  f.room.setPlayerDiscProperties(taker, { x: 856, y: 0, xspeed: 0, yspeed: 0 });
  f.input(taker, 16); await f.steps(2); f.input(taker, 0);
  assert.equal(fk.isRestartActive(), false);
  assert.equal(fk.isRepositioning(keeper), false);
  assert.equal(f.room.getPlayerDisc(keeper).cMask, original);
  assert.deepEqual(f.errors, []);
});
