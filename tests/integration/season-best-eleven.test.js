const test = require('node:test'), assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');
const { createSupabaseFixture } = require('../fixtures/supabase-account-backend');
const formation = require('../../config/formations/4-2-3-1');
const { mirrorRoom } = require('../fixtures/mirror-room');
const display = () => ({ entries: formation.bestEleven.map((s,i) => ({
  slotKey: s.key, position: s.position, player: { uid: `best-${i}`, displayName: `Best ${i}` } })) });
test('formation display bots occupy Best 11 slots, have no sessions, consume no human slots and leave before play', async t => {
  const backend = createSupabaseFixture();
  let loads = 0;
  backend.repository.getSeasonBestEleven = async () => { loads++; return display(); };
  const f = createFullFlowRoom({ accountRepository: backend.repository, hostOperations: true,
    capacityConfig: { publicLimit: 30, adminReservedSlots: 3 } });
  t.after(() => f.close());
  await f.boot(22); await f.steps(2);
  const counts = [];
  f.room.setProperties = props => counts.push(props.playerCount);
  const bots = f.config.seasonBestElevenSystem.getEntries();
  assert.equal(bots.length, 11);
  assert.equal(f.room.players.length, 33);
  assert.equal(f.flow.state.assignments.size <= 22, true);
  const peer = mirrorRoom(f, { frameOrdered: true }); t.after(() => peer.close());
  for (const bot of bots) {
    const p = f.room.getPlayer(bot.id);
    assert.equal(p.name, bot.player.displayName);
    assert.equal(f.config.playerSessions.get(bot.id), null);
    assert.equal(p.disc.invMass, 0); assert.equal(p.disc.cGroup, 0);
    assert.deepEqual({ x:p.disc.pos.x, y:p.disc.pos.y }, bot.position);
  }
  for (let id = 23; id <= 30; id++) await f.join(id);
  await f.settle(); await f.steps(2);
  assert.equal(f.config.playerSessions.get(23).login, true);
  assert.equal(counts.at(-1), 30);
  assert.equal(f.room.players.length, 41);
  peer.check();
  await f.draft(); await f.kickOff();
  assert.equal(f.config.seasonBestElevenSystem.getEntries().length, 0);
  assert.ok(bots.every(b => !f.room.getPlayer(b.id)));
  assert.equal(f.room.players.length, 30);
  peer.check();
  f.flow.restart(); await f.settle(); await f.steps(2);
  assert.equal(loads, 2);
  assert.equal(f.config.seasonBestElevenSystem.getEntries().length, 11);
  peer.check();
  f.config.seasonBestElevenSystem.finalize();
  assert.equal(f.config.seasonBestElevenSystem.getEntries().length, 0);
  assert.equal(f.room.players.length, 30);
  peer.check();
  assert.deepEqual(f.errors, []);
});
test('late season query cannot populate a different map or a finalized room', async t => {
  const backend = createSupabaseFixture(); let resolve;
  backend.repository.getSeasonBestEleven = () => new Promise(r => { resolve = r; });
  const f = createFullFlowRoom({ accountRepository: backend.repository }); t.after(() => f.close());
  await f.boot(22);
  assert.equal(typeof resolve, 'function');
  f.config.seasonBestElevenSystem.clear();
  resolve(display()); await f.settle();
  assert.equal(f.config.seasonBestElevenSystem.getEntries().length, 0);
  assert.equal(f.room.players.length, 22);
});
