// Explicit operator tool. Never invoked on join, by a timer, or on retry.
const { randomBytes } = require('node:crypto');
const { validatePassword, isUuid } = require('../src/services/supabase/shared-account.service');
const fail = code => { throw Object.assign(new Error(code), { code }); };

async function repairCredential({ client, uid, token, fence, action, password,
  allRoomsStopped, updateAuth, verifyAuth }) {
  if (allRoomsStopped !== true) fail('confirm_all_rooms_stopped_first');
  if (!isUuid(uid) || !isUuid(token) || !/^[1-9][0-9]*$/u.test(String(fence))) fail('invalid_repair_identity');
  if (!['finish-register', 'cancel-register', 'reset-password'].includes(action)) fail('invalid_repair_action');
  const targetPassword = action === 'cancel-register' ? randomBytes(32).toString('base64url') : validatePassword(password);
  let record, nextFence;
  await client.query('BEGIN');
  try {
    const result = await client.query('SELECT o.*, p.auth_email, p.password_protected FROM hb_identity.credential_operations o JOIN hb_identity.profiles p USING(uid) WHERE o.uid=$1 FOR UPDATE OF o,p', [uid]);
    record = result.rows[0];
    if (!record || record.state === 'idle' || record.token !== token || String(record.fence) !== String(fence)) fail('repair_selection_stale');
    if (action.endsWith('register') && (record.kind !== 'register' || record.password_protected || !record.claim_token)) fail('repair_action_mismatch');
    if (action === 'reset-password' && (record.kind !== 'change' || !record.password_protected)) fail('repair_action_mismatch');
    // Fence old callbacks and COMMIT the manual block BEFORE an external Auth
    // mutation. Any subsequent timeout leaves the account blocked, never prepared.
    const fenced = await client.query("UPDATE hb_identity.credential_operations SET state='manual',fence=fence+1,expires_at=NULL,updated_at=clock_timestamp() WHERE uid=$1 RETURNING fence::text", [uid]);
    nextFence = fenced.rows[0].fence;
    await client.query('COMMIT');
  } catch (error) { await client.query('ROLLBACK'); throw error; }

  await updateAuth(uid, targetPassword);
  await verifyAuth(record.auth_email, targetPassword, uid);
  await client.query('BEGIN');
  try {
    const current = await client.query('SELECT token,fence::text,state FROM hb_identity.credential_operations WHERE uid=$1 FOR UPDATE', [uid]);
    if (current.rows[0]?.token !== token || current.rows[0].fence !== nextFence || current.rows[0].state !== 'manual') fail('repair_selection_stale');
    if (action === 'finish-register') {
      await client.query('SELECT hb_identity.hb_password_finish_v1($1::uuid,$2::text,$3::uuid,$4::text)', [uid, record.auth_hash, record.claim_token, targetPassword]);
    } else if (action === 'cancel-register') {
      const cancelled = await client.query('SELECT hb_identity.hb_password_cancel_v1($1::uuid,$2::uuid) AS removed', [uid, record.claim_token]);
      if (cancelled.rows[0]?.removed !== true) fail('repair_claim_changed');
    } else {
      await client.query('SELECT hb_identity.hb_password_copy_set_v1($1::uuid,$2::text,$3::text)', [uid, record.auth_hash, targetPassword]);
    }
    await client.query("UPDATE hb_identity.credential_operations SET state='idle',token=NULL,claim_token=NULL,expires_at=NULL,updated_at=clock_timestamp() WHERE uid=$1", [uid]);
    await client.query('COMMIT');
  } catch (error) { await client.query('ROLLBACK'); throw error; }
  return { repaired: true, action };
}

async function main() {
  require('dotenv').config({ quiet: true });
  const option = name => process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined;
  const { Client } = require('pg');
  const { poolOptions } = require('../src/services/supabase/postgres-document.store');
  const client = new Client(poolOptions());
  try {
    await client.connect();
    if (process.argv.includes('--list')) {
      const result = await client.query("SELECT uid,token,fence::text,kind,state,updated_at FROM hb_identity.credential_operations WHERE state<>'idle' ORDER BY updated_at");
      console.log(JSON.stringify(result.rows, null, 2)); return;
    }
    if (!process.argv.includes('--confirm-all-rooms-stopped')) fail('confirm_all_rooms_stopped_first');
    const action = option('--action');
    let password;
    if (action !== 'cancel-register') {
      if (!process.argv.includes('--password-stdin')) fail('password_stdin_required');
      password = require('node:fs').readFileSync(0, 'utf8').replace(/\r?\n$/u, '');
    }
    const url = process.env.SUPABASE_URL.trim().replace(/\/+$/u, '');
    const key = (process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY).trim();
    const headers = { apikey: key, ...(!key.startsWith('sb_') ? { Authorization: `Bearer ${key}` } : {}), 'Content-Type': 'application/json' };
    const send = async (endpoint, body) => {
      const result = await fetch(url + endpoint, { method: 'POST', headers,
        body: JSON.stringify(body), signal: AbortSignal.timeout(10000) });
      if (!result.ok) fail('repair_auth_request_failed');
      return result.json();
    };
    const result = await repairCredential({ client, uid: option('--uid'), token: option('--token'),
      fence: option('--fence'), action, password, allRoomsStopped: true,
      updateAuth: async (uid, value) => {
        const response = await fetch(`${url}/auth/v1/admin/users/${uid}`, { method: 'PUT', headers,
          body: JSON.stringify({ password: value }), signal: AbortSignal.timeout(10000) });
        if (!response.ok) fail('repair_auth_update_failed');
      },
      verifyAuth: async (email, value, uid) => {
        const result = await send('/auth/v1/token?grant_type=password', { email, password: value });
        if (result?.user?.id !== uid) fail('repair_auth_uid_mismatch');
      },
    });
    console.log(JSON.stringify(result));
  } finally { await client.end().catch(() => {}); }
}
if (require.main === module) main().catch(error => {
  // Do not print provider/SQL messages or the supplied password.
  console.error('Manual repair failed: ' + (/^[a-z_]+$/u.test(error.code || '') ? error.code : 'operator_review_required'));
  process.exitCode = 1;
});
module.exports = { repairCredential };
