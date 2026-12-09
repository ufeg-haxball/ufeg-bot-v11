const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');
const { createSupabaseFixture } = require('../fixtures/supabase-account-backend');

function fixture({ backend = createSupabaseFixture() } = {}) {
  const f = createFullFlowRoom({ accountRepository: backend.repository,
    playerAccessConfig: { autoRegister: true, replaceDuplicateAuth: true } });
  async function enter(id, name, auth) {
    const [[visible]] = f.config.modifyPlayerDataBefore(id, name, 'tr', null, `conn-${id}`, auth);
    f.sandbox.playerJoin(id, visible, 'tr', null, `conn-${id}`, auth);
    const session = f.config.playerSessions.get(id);
    if (session) session.joinReady = true;
    await f.settle();
    return f.config.playerSessions.get(id);
  }
  return { ...f, backend, enter };
}

test('password-bearing chat actions are consumed before broadcast and never reach logs', async t => {
  const f = fixture(); t.after(() => f.close());
  const log = t.mock.method(console, 'error', () => {});
  const owner = await f.enter(1, 'Owner', 'auth-owner');
  await f.enter(2, 'OtherPlayer', 'auth-other');
  f.messages.length = 0;
  for (const command of ['!kayit InitialPass123', '!sifredegis UpdatedPass123', '!sifremiunuttum']) {
    assert.equal(f.chat(1, command), false); await f.settle();
  }
  assert.equal(f.backend.copies.get(owner.uid), 'UpdatedPass123');
  const secretReplies = f.messages.filter(m => /InitialPass123|UpdatedPass123/u.test(m.text));
  assert.ok(secretReplies.length > 0, 'password recovery still privately works');
  assert.ok(secretReplies.every(m => m.id === 1));
  assert.ok(!f.messages.some(m => /!kayit InitialPass123|!sifredegis UpdatedPass123/u.test(m.text)));
  assert.ok(!JSON.stringify(log.mock.calls).includes('UpdatedPass123'));
  assert.ok(!JSON.stringify(f.backend.root).includes('UpdatedPass123'));
});

test('five wrong passwords kick without a ban and do not close the still-unverified auth source early', async t => {
  const f = fixture(); t.after(() => f.close());
  const owner = await f.enter(1, 'Protected', 'owner-auth');
  f.chat(1, '!register OwnerPass123'); await f.settle();
  f.backend.advance(60001); // Registration itself consumed the previous nick window.
  f.sandbox.playerLeave(1); await f.settle();
  const guest = await f.enter(2, 'Guest', 'guest-auth');
  const incoming = await f.enter(3, 'Protected', 'guest-auth');
  for (let i = 0; i < 5; i++) { f.chat(3, '!login WrongPass123'); await f.settle(); }
  assert.equal(incoming.failedAttempts, 5);
  assert.equal(f.room.getPlayer(3), undefined); assert.ok(f.room.getPlayer(2));
  assert.equal(f.config.playerSessions.get(2), guest);
  assert.notEqual(guest.uid, owner.uid);
});

test('a successful same-auth ghost closes only its own room connection', async t => {
  const backend = createSupabaseFixture(), p2 = fixture({ backend }), another = fixture({ backend });
  t.after(() => p2.close()); t.after(() => another.close());
  const first = await p2.enter(1, 'Original', 'same-auth');
  const remote = await another.enter(1, 'Original', 'same-auth');
  assert.equal(first.uid, remote.uid);
  await p2.enter(25, 'ChangedNickname', 'same-auth');
  assert.equal(p2.room.getPlayer(1), undefined); assert.ok(another.room.getPlayer(1));
  assert.equal(another.config.playerSessions.get(1).login, true);
});

test('native first join plays without a registration command and later protects the same account', async t => {
  const f = fixture(); t.after(() => f.close());
  const session = await f.enter(1, 'FirstVisitor', 'auth-first');
  assert.equal(session.login, true);
  assert.equal(f.backend.profiles.get(session.uid).password_protected, false);
  assert.notEqual(f.room.getPlayer(1).team.id, 0);
  const uid = session.uid, team = f.room.getPlayer(1).team.id;
  f.backend.root.users[uid].profile.xp = 1234;
  session.xp = 1234;
  assert.equal(f.chat(1, '!register PrivatePass123'), false);
  await f.settle();
  assert.equal(session.uid, uid);
  assert.equal(session.passwordProtected, true);
  assert.equal(session.xp, 1234);
  assert.equal(f.backend.root.users[uid].profile.xp, 1234);
  assert.equal(f.backend.accounts.size, 1);
  assert.equal(f.room.getPlayer(1).team.id, team);
  assert.ok(!f.messages.some(m => m.text.includes('PrivatePass123')));
  assert.deepEqual(f.errors, []);
});

test('native same-auth different-nick reconnect transfers the account and closes the old connection', async t => {
  const f = fixture(); t.after(() => f.close());
  const first = await f.enter(1, 'Original', 'shared-auth');
  const next = await f.enter(2, 'NewNickname', 'shared-auth');
  assert.equal(next.login, true);
  assert.equal(next.uid, first.uid);
  assert.equal(next.name, 'NewNickname');
  assert.equal(next.joinedName, 'NewNickname');
  assert.equal(f.room.getPlayer(1), undefined);
  assert.equal(f.config.playerSessions.get(1), null);
  assert.equal(f.backend.accounts.size, 1);
  assert.deepEqual(f.errors, []);
});

test('native foreign protected nickname waits for a password and cannot evict the active auth session early', async t => {
  const f = fixture(); t.after(() => f.close());
  const owner = await f.enter(1, 'Protected', 'owner-auth');
  f.chat(1, '!register OwnerPass123'); await f.settle();
  assert.equal(owner.passwordProtected, true);
  f.sandbox.playerLeave(1); await f.settle();
  const visitor = await f.enter(2, 'Visitor', 'visitor-auth');
  const incoming = await f.enter(3, 'Protected', 'visitor-auth');
  assert.equal(incoming.login, false);
  assert.equal(f.room.getPlayer(3).team.id, 0);
  assert.equal(f.config.playerSessions.get(2), visitor);
  f.chat(3, '!login WrongPass123'); await f.settle();
  assert.equal(incoming.failedAttempts, 1);
  assert.ok(f.room.getPlayer(2));
  f.chat(3, '!login OwnerPass123'); await f.settle();
  assert.equal(incoming.login, true);
  assert.equal(incoming.uid, owner.uid);
  assert.equal(f.room.getPlayer(2), undefined);
  assert.deepEqual(f.errors, []);
});

for (const team of [1, 2]) test(`native live team ${team}: different-nick auth reconnect preserves lineup and enters the bench`, async t => {
  const f = fixture(); t.after(() => f.close());
  await f.boot(14); await f.draft(); await f.kickOff();
  const oldId = f.flow.state.captains[team];
  const oldSession = f.config.playerSessions.get(oldId);
  const previous = f.flow.state.lineup.assignments.find(p => p.playerId === oldId);
  const record = f.config.matchData.get(oldId);
  const incoming = await f.enter(25, 'ChangedNickname', oldSession.auth);
  assert.equal(incoming.uid, oldSession.uid);
  assert.equal(f.room.getPlayer(oldId), undefined);
  assert.equal(f.flow.state.lockedMatchTeams.get(25), team);
  assert.equal(f.flow.state.lineup.assignments.find(p => p.playerId === 25).slotKey, previous.slotKey);
  assert.equal(f.config.substitutionSystem.isWaiting(25), true);
  assert.equal(f.config.matchData.get(25), record);
  assert.deepEqual(f.errors, []);
});
