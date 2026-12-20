// Common 30-second deadline and five counted failures; injectable clock for room tests.
function createLoginGate({ isCurrent, isAuthenticated, onCountdown, onKick,
  now = Date.now, scheduleTimeout = setTimeout, cancelTimeout = clearTimeout }) {
  let deadlineAt = 0, failedAttempts = 0, pending = false, closed = false;
  const timers = [];
  const fail = code => { throw Object.assign(new Error(code), { code }); };
  const active = () => !closed && isCurrent();
  const clear = () => { for (const timer of timers.splice(0)) cancelTimeout(timer); };
  function close() { closed = true; clear(); }
  function check() {
    if (!active()) fail('stale_session');
    if (deadlineAt && now() >= deadlineAt) {
      close(); onKick('login_deadline_expired', false); fail('login_deadline_expired');
    }
  }
  function beginPasswordWindow() {
    if (!active() || isAuthenticated() || deadlineAt) return;
    deadlineAt = now() + 30000;
    onCountdown(30);
    for (const seconds of [20, 10, 0]) {
      const timer = scheduleTimeout(() => {
        if (!active() || isAuthenticated() || !deadlineAt) return;
        if (seconds) onCountdown(seconds);
        else { close(); onKick('login_deadline_expired', false); }
      }, (30 - seconds) * 1000);
      timer?.unref?.(); timers.push(timer);
    }
  }
  async function runManualAction(operation) {
    check();
    if (pending) fail('operation_pending');
    pending = true;
    try { const result = await operation(); check(); return result; }
    catch (error) {
      if (active() && !['request_timeout', 'invalid_password_format', 'INVALID_PASSWORD_FORMAT',
        'network_error', 'backend_request_failed', 'service_credentials_invalid',
        'database_error', 'database_conflict',
        'rate_limited', 'login_deadline_expired', 'stale_session', 'operation_pending',
        'credential_operation_busy', 'credential_operation_stale', 'credential_operation_expired',
        'credential_manual_repair_required', 'credential_protocol_not_activated',
        'credential_protocol_upgrade_required'].includes(error?.code)) {
        failedAttempts++;
        if (failedAttempts >= 5) { close(); onKick('too_many_failed_attempts', false); }
      }
      throw error;
    } finally { pending = false; }
  }
  return { beginPasswordWindow, runManualAction, close,
    authenticated() { clear(); deadlineAt = 0; failedAttempts = 0; },
    assertCurrent: check,
    get deadlineAt() { return deadlineAt; }, get failedAttempts() { return failedAttempts; },
    get isPending() { return pending; }, get isClosed() { return closed; },
  };
}
module.exports = { createLoginGate };
