const test = require('node:test');
const assert = require('node:assert/strict');
const { createRedCardBanSystem } = require('../../src/room/players/red-card-ban.system');
const { hashBanConnection } = require('../../src/room/players/ban-connection');

test('red card retries retain the connection snapshot after the player has left', async t => {
  let session = { uid: 'u1', auth: 'a1', conn: 'native-ip' };
  const attempts = [], timers = [];
  const system = createRedCardBanSystem({ getSession: () => session, now: () => 1000,
    getTimedBans: () => ({ async banUser(record) {
      attempts.push({ connHash: record.connHash, banTime: record.banTime });
      if (attempts.length === 1) throw new Error('offline');
    } }),
    scheduleTimeout(callback) { const timer = { callback }; timers.push(timer); return timer; },
    cancelTimeout() {},
  });
  t.after(() => system.finalize());
  system.award(1);
  session = null;
  await new Promise(resolve => setImmediate(resolve));
  await timers[0].callback();
  assert.equal(attempts.length, 2);
  assert.equal(attempts[0].connHash, hashBanConnection('native-ip'));
  assert.equal(attempts[1].connHash, attempts[0].connHash);
  assert.equal(JSON.stringify(attempts).includes('native-ip'), false);
});

test('third positional violation records a one-hour suspension with the requested explanation', async () => {
  const { createDisciplineBanSystem } = require('../../src/room/players/red-card-ban.system');
  const timers = [], saved = [];
  const system = createDisciplineBanSystem({
    getSession: () => ({ uid: 'u1', auth: 'a1', name: 'Demo' }), now: () => 1000,
    getTimedBans: () => ({ async banUser(record) { saved.push(record); } }),
    banMinutes: 60, reasonKey: 'positionViolation.banReason', operationPrefix: 'position-violation',
    scheduleTimeout: (callback, delay) => { const timer = { callback, delay }; timers.push(timer); return timer; },
    cancelTimeout: () => {},
  });
  system.award(1, 0);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(timers.length, 0);
  assert.equal(saved[0].banTime, 1000 + 60 * 60_000);
  assert.equal(saved[0].explainBan, 'Pozisyon ihlali · 1 saat boyunca odaya giremezsin.');
  assert.match(saved[0].operationId, /^position-violation:/);
  system.finalize();
});

test('red card captures account before departure and bans for fifteen minutes after display', async () => {
  let session = { uid: 'u1', auth: 'a1', name: 'Demo' };
  const timers = [], saved = [];
  const system = createRedCardBanSystem({ getSession: () => session, now: () => 1000,
    getTimedBans: () => ({ async banUser(record) { saved.push(record); } }),
    scheduleTimeout: (callback, delay) => { const timer = { callback, delay }; timers.push(timer); return timer; },
    cancelTimeout: () => {} });
  system.award(1);
  system.award(1);
  assert.equal(timers.length, 0);
  session = null;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(saved.length, 1);
  assert.equal(saved[0].banTime, 3000 + 15 * 60_000);
  assert.equal(saved[0].enforceAt, 3000);
  assert.equal(saved[0].explainBan, 'Kırmızı kart · 15 dakika boyunca odaya giremezsin.');
  assert.equal(saved[0].uid, 'u1');
  system.finalize();
});

test('red card ban persistence failure retries without extending the deadline', async () => {
  const timers = [], attempts = [];
  const system = createRedCardBanSystem({ getSession: () => ({ uid: 'u1', auth: 'a1' }), now: () => 1000,
    getTimedBans: () => ({ async banUser(record) {
      attempts.push(record.banTime);
      if (attempts.length === 1) throw new Error('offline');
    } }),
    scheduleTimeout: (callback, delay) => { const timer = { callback, delay }; timers.push(timer); return timer; },
    cancelTimeout: () => {} });
  system.award(1);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(timers[0].delay, 5000);
  await timers[0].callback();
  assert.equal(attempts[0], attempts[1]);
  system.finalize();
});
