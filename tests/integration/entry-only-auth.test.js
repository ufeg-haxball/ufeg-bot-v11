const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');
const { createSupabaseFixture } = require('../fixtures/supabase-account-backend');

test('a later Supabase outage cannot evict authenticated teams or turn a live match into a forfeit', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  let offline = false;
  const backend = createSupabaseFixture({ beforeRequest() {
    if (offline) return { ok: false, status: 504, json: async () => ({ code: 'request_timeout' }) };
  } });
  const f = createFullFlowRoom({ accountRepository: backend.repository });
  t.after(() => f.close());
  await f.boot(); await f.draft(); await f.kickOff();
  await f.settle();
  const requests = backend.requests.length;
  const roster = [...f.flow.state.lockedMatchTeams];
  offline = true;
  t.mock.timers.tick(60_000); await f.settle();
  await f.steps(120);
  assert.equal(backend.requests.length, requests, 'playing does not poll shared account bindings');
  assert.equal(f.room.players.length, 14);
  assert.equal(f.room.players.filter(p => p.team.id === 1).length, 7);
  assert.equal(f.room.players.filter(p => p.team.id === 2).length, 7);
  for (const p of f.room.players) assert.equal(f.config.playerSessions.get(p.id).login, true);
  assert.deepEqual([...f.flow.state.lockedMatchTeams], roster);
  assert.equal(f.config.isMatchFinished(), false);
  assert.equal(f.config.matchData.getLastMatch(), null);
  assert.deepEqual(f.errors, []);

  // A fresh same-auth connection must still verify; it cannot inherit the old
  // connection's ready flag during the outage or evict that authenticated actor.
  const old = f.room.players[0], session = f.config.playerSessions.get(old.id);
  const id = 30;
  const data = f.config.modifyPlayerDataBefore(id, session.joinedName, 'tr', null, 'outage-conn', old.auth);
  f.sandbox.playerJoin(id, data[0][0], 'tr', null, 'outage-conn', old.auth);
  await f.settle();
  assert.ok(backend.requests.length > requests, 'a new connection does request account verification');
  assert.equal(f.config.playerSessions.get(id).login, false);
  assert.equal(f.room.getPlayer(id).team.id, 0);
  assert.equal(f.config.playerSessions.get(old.id), session);
  assert.equal(session.login, true); assert.ok(f.room.getPlayer(old.id));
  assert.equal(f.config.isMatchFinished(), false);
});
