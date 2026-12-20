const test = require('node:test');
const assert = require('node:assert/strict');
const { captureRefereeSnapshot } = require('../../src/football/rules/referee-snapshot');
const { createFoulSystem } = require('../../src/football/rules/foul.system');

test('referee snapshots freeze entry permission without changing native teams or positions', () => {
  const waiting = new Set([3]);
  const players = [1, 2, 3].map(id => ({ id, team: id === 1 ? 1 : 2,
    disc: { pos: { x: id * 20, y: 0 }, speed: { x: 0, y: 0 }, radius: 15 } }));
  const room = { players }, before = structuredClone(players);
  const excluded = { isPlayerExcluded: id => waiting.has(id) };
  const snapshot = captureRefereeSnapshot(room, excluded);
  assert.deepEqual(snapshot.players.map(p => p.id), [1, 2]);
  waiting.clear();
  assert.deepEqual(captureRefereeSnapshot(room, excluded).players.map(p => p.id), [1, 2, 3]);
  assert.deepEqual(snapshot.players.map(p => p.id), [1, 2]);
  assert.deepEqual(players, before);
});

for (const sampled of [true, false]) {
  test(`foul snapshot excludes inactive entrants before deferred assessment (sampled=${sampled})`, () => {
    const waiting = new Set([3]), queue = [];
    const players = [
      { id: 1, team: 1, disc: { pos: { x: 0, y: 0 }, speed: { x: 3, y: 0 } } },
      { id: 2, team: 2, disc: { pos: { x: 30, y: 0 }, speed: { x: 0, y: 0 } } },
      { id: 3, team: 2, disc: { pos: { x: 60, y: 0 }, speed: { x: 0, y: 0 } } },
    ];
    const room = { players, getPlayer: id => players.find(p => p.id === id),
      getBall: () => ({ pos: { x: 30, y: 0 }, speed: { x: 0, y: 0 } }) };
    let judged;
    const system = createFoulSystem({ getRoom: () => room, getCurrentMapType: () => 'match',
      isPlayerExcluded: id => waiting.has(id), runAfterGameTick: cb => queue.push(cb),
      decideFoul: candidate => { judged = candidate.snapshot; return { isFoul: false }; },
    });
    system.handleSlideStart(1);
    if (!sampled) players[1].disc = structuredClone(players[1].disc);
    const event = system.handleSlidePlayerCollision({ slidingPlayerId: 1, otherPlayerId: 2 });
    assert.ok(event);
    waiting.clear();
    queue.splice(0).forEach(cb => cb());
    assert.deepEqual(judged.players.map(p => p.id), [1, 2]);
  });
}
