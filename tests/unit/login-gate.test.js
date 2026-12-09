const test = require('node:test');
const assert = require('node:assert/strict');
const { createLoginGate } = require('../../src/room/players/login-gate');
function fixture() {
  let clock = 0, current = true, login = false;
  const timers = new Set(), warnings = [], kicks = [];
  const gate = createLoginGate({ now: () => clock, isCurrent: () => current, isAuthenticated: () => login,
    onCountdown: n => warnings.push(n), onKick: (...args) => kicks.push(args),
    scheduleTimeout(fn, delay) { const t = { fn, at: clock + delay }; timers.add(t); return t; },
    cancelTimeout: t => timers.delete(t),
  });
  return { gate, timers, warnings, kicks, setCurrent: value => { current = value; },
    setLogin: value => { login = value; }, setClock: value => { clock = value; },
    advance(ms) { clock += ms; for (const t of [...timers]) if (t.at <= clock) { timers.delete(t); t.fn(); } } };
}
const failure = code => async () => { throw Object.assign(new Error(code), { code }); };
test('login gate runs one 30/20/10 countdown; bad passwords never renew it', async () => {
  const f = fixture(); f.gate.beginPasswordWindow(); f.gate.beginPasswordWindow();
  assert.equal(f.gate.deadlineAt, 30000); assert.equal(f.timers.size, 3);
  await assert.rejects(f.gate.runManualAction(failure('invalid_credentials')));
  f.advance(10000); f.advance(10000); assert.deepEqual(f.warnings, [30, 20, 10]);
  f.advance(10000); assert.deepEqual(f.kicks, [['login_deadline_expired', false]]);
});
test('only counted failures cause the fifth-attempt kick', async () => {
  const f = fixture();
  for (const code of ['invalid_password_format', 'request_timeout', 'rate_limited']) {
    await assert.rejects(f.gate.runManualAction(failure(code)));
  }
  assert.equal(f.gate.failedAttempts, 0);
  for (let i = 0; i < 5; i++) await assert.rejects(f.gate.runManualAction(failure('invalid_credentials')));
  assert.equal(f.gate.failedAttempts, 5); assert.deepEqual(f.kicks, [['too_many_failed_attempts', false]]);
});

test('provider outages do not count as wrong passwords or extend the login deadline', async () => {
  const f = fixture(); f.gate.beginPasswordWindow();
  for (const code of ['network_error', 'backend_request_failed', 'service_credentials_invalid',
    'database_error', 'database_conflict']) {
    await assert.rejects(f.gate.runManualAction(failure(code)), { code });
  }
  assert.equal(f.gate.failedAttempts, 0); assert.deepEqual(f.kicks, []);
  assert.equal(f.gate.deadlineAt, 30000);
  f.advance(30000);
  assert.deepEqual(f.kicks, [['login_deadline_expired', false]]);
});
test('late success is rejected even when the host has not dispatched the deadline timer', async () => {
  const f = fixture(); f.gate.beginPasswordWindow();
  let resolve;
  const pending = f.gate.runManualAction(() => new Promise(r => { resolve = r; }));
  f.setClock(30000); resolve({ uid: 'late' });
  await assert.rejects(pending, { code: 'login_deadline_expired' });
  assert.deepEqual(f.kicks, [['login_deadline_expired', false]]);
});
test('parallel requests, old session results and queued timers cannot authenticate recycled connections', async () => {
  const f = fixture(); f.gate.beginPasswordWindow(); const stale = [...f.timers];
  let resolve;
  const pending = f.gate.runManualAction(() => new Promise(r => { resolve = r; }));
  await assert.rejects(f.gate.runManualAction(async () => null), { code: 'operation_pending' });
  f.setCurrent(false); resolve({ uid: 'old' });
  await assert.rejects(pending, { code: 'stale_session' });
  for (const t of stale) t.fn(); assert.deepEqual(f.kicks, []);
  f.gate.close(); assert.equal(f.timers.size, 0);
});
test('successful authentication and close invalidate previously queued timers', () => {
  const f = fixture(); f.gate.beginPasswordWindow(); const stale = [...f.timers];
  f.setLogin(true); f.gate.authenticated();
  for (const t of stale) t.fn();
  assert.equal(f.gate.deadlineAt, 0); assert.equal(f.timers.size, 0); assert.deepEqual(f.kicks, []);
  f.gate.close();
});
