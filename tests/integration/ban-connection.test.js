const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');
const { createSupabaseFixture } = require('../fixtures/supabase-account-backend');
const { hashBanConnection } = require('../../src/room/players/ban-connection');

async function join(f, id, conn) {
  const auth = `fresh-auth-${id}`;
  const data = f.config.modifyPlayerDataBefore(id, `NewPlayer${id}`, 'tr', null, conn, auth);
  assert.ok(data);
  f.sandbox.playerJoin(id, data[0][0], 'tr', null, conn, auth);
  await f.settle();
  return f.config.playerSessions.get(id);
}

for (const secondYellow of [false, true]) for (const teamId of [1, 2]) {
  test(`native team ${teamId} ${secondYellow ? 'second yellow' : 'red card'} bans fresh auth on same IP`, async t => {
    const backend = createSupabaseFixture();
    const f = createFullFlowRoom({ accountRepository: backend.repository,
      playerAccessConfig: { autoRegister: true } });
    t.after(() => f.close());
    await f.boot(); await f.draft(); await f.kickOff();
    const offender = f.room.players.find(p => p.team.id === teamId);
    const victim = f.room.players.find(p => p.team.id === 3 - teamId);
    const conn = offender.conn;
    const event = { offenderId: offender.id, offenderTeamId: teamId, victimId: victim.id,
      victimTeamId: 3 - teamId, position: { x: -600, y: 0 }, decision: { sanction: secondYellow ? 'yellow' : 'red' } };
    if (secondYellow) {
      f.config.refereeSystem.handleFoul({...event,id:1});
      f.config.refereeSystem.handleAction('out');
      f.config.freeKickSystem.resetAll();
    }
    f.config.refereeSystem.handleFoul(event);
    await f.settle(); await f.config.timedBanSystem.flush();
    const stored = (await backend.repository.listTimedBans())[0];
    assert.equal(stored.connHash, hashBanConnection(conn));
    f.sandbox.playerLeave(offender.id); await f.settle();
    const kicks = [], kick = f.room.kickPlayer;
    f.room.kickPlayer = (...args) => { kicks.push(args); return kick(...args); };
    const before = backend.requests.length;
    assert.equal(await join(f, 30, conn), null);
    assert.equal(f.room.getPlayer(30), undefined);
    assert.equal(backend.requests.length, before, 'IP denial precedes account lookup/creation');
    assert.equal(kicks.length, 1);
    assert.equal(kicks[0][0], 30);
    assert.equal(kicks[0][2], false, 'rejected attempts do not create permanent native bans');
    assert.match(kicks[0][1], /IP/);
    assert.equal((await join(f, 31, 'independent-ip')).login, true);
    const unban = await f.config.timedBanSystem.unbanUser(stored.auth);
    assert.equal(unban.success, true);
    assert.equal((await join(f, 32, conn)).login, true);
    assert.deepEqual(f.errors, []);
  });
}
