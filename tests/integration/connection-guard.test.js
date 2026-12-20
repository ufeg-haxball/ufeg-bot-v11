const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');
const { createSupabaseFixture } = require('../fixtures/supabase-account-backend');

async function join(f, id, auth, conn, flag = 'tr') {
  const data = f.config.modifyPlayerDataBefore(id, `Player${id}`, flag, null, conn, auth);
  assert.ok(data);
  f.sandbox.playerJoin(id, data[0][0], flag, null, conn, auth);
  await f.settle();
  return f.config.playerSessions.get(id);
}

function captureKicks(f) {
  const kicks = [], kick = f.room.kickPlayer;
  f.room.kickPlayer = (...args) => { kicks.push(args); return kick(...args); };
  return kicks;
}

for (const language of ['tr', 'en']) {
  test(`same native IP is guarded before account reads, language=${language}`, async t => {
    const backend = createSupabaseFixture();
    const f = createFullFlowRoom({ accountRepository: backend.repository,
      playerAccessConfig: { autoRegister: true, replaceDuplicateAuth: true } });
    t.after(() => f.close());
    const kicks = captureKicks(f);
    const old = await join(f, 1, 'auth-a', 'ip-a', language);
    assert.equal(old.login, true);
    const requests = backend.requests.length;
    assert.equal(await join(f, 2, 'auth-b', 'ip-a', language), null);
    assert.equal(backend.requests.length, requests, 'rejected arrival never queries or registers an account');
    assert.equal(f.room.getPlayer(2), undefined);
    assert.equal(f.config.playerSessions.get(1), old);
    assert.equal(old.login, true);
    assert.equal(kicks.length, 1);
    assert.equal(kicks[0][0], 2);
    assert.equal(kicks[0][2], false);
    assert.match(kicks[0][1], /IP/);
    // An independent IP may enter; after the original leaves its IP is free.
    assert.equal((await join(f, 3, 'auth-c', 'ip-c')).login, true);
    f.sandbox.playerLeave(1); await f.settle();
    assert.equal((await join(f, 4, 'auth-d', 'ip-a')).login, true);
    assert.deepEqual(f.errors, []);
  });
}

test('pending first authentication already occupies the IP; rejected join cannot cancel it', async t => {
  let resolveLookup, lookups = 0;
  const f = createFullFlowRoom({ enableMatchFlow: false, enableTimedBans: false,
    accountRepository: {
      tryAutoLogin() { lookups++; return new Promise(resolve => { resolveLookup = resolve; }); },
    } });
  t.after(() => f.close());
  const kicks = captureKicks(f);
  const old = await join(f, 1, 'auth-a', 'ip-a');
  assert.equal(old.login, false);
  assert.equal(await join(f, 2, 'auth-b', 'ip-a'), null);
  assert.equal(lookups, 1);
  assert.equal(f.config.playerSessions.get(1), old);
  assert.equal(f.room.players.length, 1);
  assert.equal(kicks[0][0], 2);
  resolveLookup({ status: 'password_required' }); await f.settle();
  assert.equal(f.config.playerSessions.get(1), old);
  assert.deepEqual(f.errors, []);
});

for (const paused of [false, true]) {
  test(`rejected same-IP arrival leaves live match roster, score and pause intact (pause=${paused})`, async t => {
    const f = createFullFlowRoom({ hostOperations: true });
    t.after(() => f.close());
    await f.boot(); await f.draft(); await f.kickOff();
    if (paused) f.room.setGamePaused(true);
    const old = f.room.getPlayer(1), session = f.config.playerSessions.get(1);
    const roster = [...f.flow.state.lockedMatchTeams];
    const score = [f.room.gameState.redScore, f.room.gameState.blueScore];
    const pause = f.room.gameState.pauseGameTickCounter;
    const kicks = captureKicks(f);
    assert.equal(await join(f, 30, 'different-auth', old.conn), null);
    assert.equal(f.room.getPlayer(1), old);
    assert.equal(f.config.playerSessions.get(1), session);
    assert.deepEqual([...f.flow.state.lockedMatchTeams], roster);
    assert.deepEqual([f.room.gameState.redScore, f.room.gameState.blueScore], score);
    assert.equal(f.room.gameState.pauseGameTickCounter, pause);
    assert.equal(f.config.isMatchFinished(), false);
    assert.equal(kicks.length, 1);
    assert.equal(kicks[0][0], 30);
    assert.deepEqual(f.errors, []);
  });
}
