const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');
const substitution = require('../../config/rules/substitution.config');
const { captureRefereeSnapshot } = require('../../src/football/rules/referee-snapshot');

for (const phase of ['little_match', 'match']) {
  test(`${phase}: players outside the pitch on the bench cannot cover a goal opportunity`, async t => {
    const f = createFullFlowRoom(); t.after(() => f.close());
    await f.boot(phase === 'match' ? 22 : 12);
    if (phase === 'match') await f.draft();
    await f.kickOff();
    const attackers = f.room.players.filter(p => p.team.id === 1);
    const defenders = f.room.players.filter(p => p.team.id === 2);
    const victim = attackers[0], offender = defenders[0];
    const bench = phase === 'match' ? substitution.positions[2] : substitution.littleMatchPositions[2];
    for (const p of f.room.players) {
      f.input(p.id, 0);
      f.room.setPlayerDiscProperties(p.id, { ...bench, xspeed: 0, yspeed: 0 });
    }
    for (const p of attackers) f.room.setPlayerDiscProperties(p.id, { x: -800, y: -300, xspeed: 0, yspeed: 0 });
    const x = phase === 'match' ? 600 : 350;
    const y = phase === 'match' ? 880 : 470;
    f.room.setPlayerDiscProperties(victim.id, { x, y, xspeed: 1, yspeed: 0 });
    f.room.setPlayerDiscProperties(offender.id, { x: x + 10, y: y + 20, xspeed: 0, yspeed: 0 });
    f.room.setDiscProperties(0, { x: x + 10, y, xspeed: 0, yspeed: 0 });
    const decision = f.config.refereeSystem.decideFoul({ victimId: victim.id, offenderId: offender.id });
    assert.equal(decision.isFoul, true);
    const snapshot = captureRefereeSnapshot(f.room);
    const field = f.config.refereeSystem.settings.field;
    snapshot.players = snapshot.players.filter(p => p.pos && p.pos.x >= field.left && p.pos.x <= field.right
      && p.pos.y >= field.top && p.pos.y <= field.bottom);
    const onPitchOnly = f.config.refereeSystem.decideFoul({ victimId: victim.id, offenderId: offender.id, snapshot });
    assert.equal(onPitchOnly.assessment.coveringDefenders, 0);
    t.diagnostic(JSON.stringify({ phase, bench, coveringDefenders: decision.assessment.coveringDefenders,
      sanction: decision.sanction, onPitchOnlySanction: onPitchOnly.sanction,
      outOfFieldDefenders: defenders.length - 1 }));
    assert.equal(decision.assessment.coveringDefenders, 0, 'all non-offending defenders are outside the pitch');
  });
}

for (const attackingTeam of [1, 2]) {
  test(`V11 team ${attackingTeam}: entry permission excludes substitutes even inside the pitch and reactivates them on release`, async t => {
    const f = createFullFlowRoom(); t.after(() => f.close());
    await f.boot(14); await f.draft(); await f.kickOff();
    const defendingTeam = 3 - attackingTeam, sign = attackingTeam === 1 ? 1 : -1;
    const entrants = [15, 16, 17, 18];
    for (const id of entrants) {
      await f.join(id);
      assert.equal(f.flow.fillManagedVacancy(id, defendingTeam), true);
      assert.equal(f.config.substitutionSystem.isWaiting(id), true);
    }
    const victim = f.room.players.find(p => p.team.id === attackingTeam);
    const offender = f.room.players.find(p => p.team.id === defendingTeam && !entrants.includes(p.id));
    for (const p of f.room.players) {
      f.input(p.id, 0);
      f.room.setPlayerDiscProperties(p.id, { x: -sign * 700, y: -700, xspeed: 0, yspeed: 0 });
    }
    f.room.setPlayerDiscProperties(victim.id, { x: sign * 750, y: 0, xspeed: sign, yspeed: 0 });
    f.room.setPlayerDiscProperties(offender.id, { x: sign * 760, y: 20, xspeed: sign * 3, yspeed: 0 });
    f.room.setDiscProperties(0, { x: sign * 760, y: 0, xspeed: 0, yspeed: 0 });
    const placeInside = () => {
      for (const [index, id] of entrants.entries()) f.room.setPlayerDiscProperties(id,
        { x: sign * 900, y: index * 20 - 30, xspeed: 0, yspeed: 0 });
    };
    placeInside();
    const before = f.config.refereeSystem.decideFoul({ victimId: victim.id, offenderId: offender.id });
    assert.equal(before.assessment.coveringDefenders, 0);
    assert.equal(before.sanction, 'yellow');
    // Exercise the actual pre-collision capture, not only direct decisions.
    f.config.foulSystem.handleSlideStart(offender.id);
    const collision = f.config.foulSystem.handleSlidePlayerCollision({
      slidingPlayerId: offender.id, otherPlayerId: victim.id,
    });
    assert.ok(collision);
    assert.ok(collision.snapshot.players.every(p => !entrants.includes(p.id)));
    f.config.substitutionSystem.handleStoppage();
    assert.ok(entrants.every(id => !f.config.substitutionSystem.isWaiting(id)));
    placeInside();
    const after = f.config.refereeSystem.decideFoul({ victimId: victim.id, offenderId: offender.id });
    assert.equal(after.assessment.coveringDefenders, 4);
    assert.equal(after.sanction, 'warning');
    const captured = f.config.refereeSystem.decideFoul(collision);
    assert.equal(captured.assessment.coveringDefenders, 0, 'later entry cannot rewrite collision-time eligibility');
    assert.deepEqual(f.errors, []);
  });
}
