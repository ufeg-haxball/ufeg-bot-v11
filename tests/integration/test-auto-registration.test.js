const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');

test('native test joins need no registration command, reach formation and replace duplicate auth', async t => {
  const accounts = new Map();
  const passwords = new Set();
  let registered = 0;
  const f = createFullFlowRoom({
    enableTimedBans: false,
    playerAccessConfig: { autoRegister: true, replaceDuplicateAuth: true },
    accountRepository: {
      async tryAutoLogin({ nameKey, playerAuth }) {
        const account = accounts.get(nameKey);
        if (!account) return { status: 'unregistered' };
        return account.auth === playerAuth ? { status: 'authenticated', account }
          : { status: 'password_required' };
      },
      async accountExists(nameKey) { return accounts.has(nameKey); },
      async authenticateOrRegister({ nameKey, displayName, playerAuth, language, mode, password }) {
        assert.equal(mode, 'register');
        assert.equal(typeof password, 'string');
        assert.ok(password.length >= 24);
        assert.equal(passwords.has(password), false, 'each account receives a unique random password');
        passwords.add(password);
        const account = { uid: `uid-${++registered}`, displayName, normalizedName: nameKey,
          auth: playerAuth, language, created: true, stats: {} };
        accounts.set(nameKey, account);
        return account;
      },
    },
  });
  t.after(() => f.close());
  async function join(id, name = `Player${id}`, auth = `auth-${id}`) {
    const conn = `conn-${id}`;
    const [[visible]] = f.config.modifyPlayerDataBefore(id, name, 'tr', null, conn, auth);
    f.sandbox.playerJoin(id, visible, 'tr', null, conn, auth);
    await f.settle();
    await f.advance(1001);
  }
  for (let id = 1; id <= 22; id++) await join(id);
  assert.equal(registered, 22);
  assert.equal(f.flow.state.phase, 'formation');
  assert.ok(f.room.players.every(p => f.config.playerSessions.get(p.id)?.login));
  const firstUid = f.config.playerSessions.get(1).uid;
  await join(23, 'Player1', 'auth-1');
  assert.equal(f.room.getPlayer(1), undefined);
  assert.equal(f.config.playerSessions.get(23).login, true);
  assert.equal(f.config.playerSessions.get(23).uid, firstUid);
  assert.equal(registered, 22, 'same auth and nickname reuse the real account');
  f.sandbox.playerLeave(23); await f.settle();
  await join(24, 'Player1', 'auth-1');
  assert.equal(f.config.playerSessions.get(24).uid, firstUid);
  assert.equal(f.config.playerSessions.get(24).login, true);
  assert.equal(registered, 22);
  assert.deepEqual(f.errors, []);
});
