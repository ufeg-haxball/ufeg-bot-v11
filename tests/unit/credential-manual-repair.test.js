const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { repairCredential } = require('../../scripts/credential-manual-repair');

function fixture({ stale = false, failAuth = false } = {}) {
  const uid = randomUUID(), token = randomUUID(), sequence = [];
  const record = { uid, token, fence: '12', state: 'manual', kind: 'change',
    password_protected: true, auth_email: 'test@players.invalid', auth_hash: 'a'.repeat(64) };
  const client = { async query(text) {
    if (text === 'BEGIN' || text === 'COMMIT' || text === 'ROLLBACK') sequence.push(text);
    if (text.startsWith('SELECT o.*')) return { rows: [{ ...record, token: stale ? randomUUID() : token }] };
    if (text.includes('RETURNING fence::text')) { record.fence = '13'; return { rows: [{ fence: '13' }] }; }
    if (text.startsWith('SELECT token')) return { rows: [{ ...record }] };
    if (text.includes('hb_password_copy_set_v1')) sequence.push('COPY_WRITE');
    return { rows: [] };
  } };
  return { sequence, options: { client, uid, token, fence: '12', action: 'reset-password',
    password: 'OperatorNewPass123!', allRoomsStopped: true,
    updateAuth: async () => { sequence.push('AUTH_WRITE'); if (failAuth) throw Object.assign(new Error(), { code: 'request_timeout' }); },
    verifyAuth: async () => { sequence.push('AUTH_VERIFY'); },
  } };
}

test('manual repair requires stopped-room confirmation before any SQL or Auth mutation', async () => {
  const f = fixture();
  await assert.rejects(repairCredential({ ...f.options, allRoomsStopped: false }), { code: 'confirm_all_rooms_stopped_first' });
  assert.deepEqual(f.sequence, []);
});
test('manual repair rejects stale token/fence before touching Auth', async () => {
  const f = fixture({ stale: true });
  await assert.rejects(repairCredential(f.options), { code: 'repair_selection_stale' });
  assert.deepEqual(f.sequence, ['BEGIN', 'ROLLBACK']);
});
test('manual repair commits the fenced block before Auth and writes the copy only after verification', async () => {
  const f = fixture();
  assert.deepEqual(await repairCredential(f.options), { repaired: true, action: 'reset-password' });
  assert.deepEqual(f.sequence, ['BEGIN', 'COMMIT', 'AUTH_WRITE', 'AUTH_VERIFY', 'BEGIN', 'COPY_WRITE', 'COMMIT']);
});
test('manual repair timeout preserves the committed manual block without copy changes or rollback attempts', async () => {
  const f = fixture({ failAuth: true });
  await assert.rejects(repairCredential(f.options), { code: 'request_timeout' });
  assert.deepEqual(f.sequence, ['BEGIN', 'COMMIT', 'AUTH_WRITE']);
});
