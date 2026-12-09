'use strict';
const { createHash, randomBytes, randomUUID } = require('node:crypto');
const { fetchJson } = require('./fetch-json');

class SharedLoginError extends Error {
  constructor(code) { super(code); this.name = 'SharedLoginError'; this.code = code; }
}
const sha256 = value => createHash('sha256').update(String(value)).digest('hex');
const isUuid = value => typeof value === 'string'
  && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(value);
const segmenter = new Intl.Segmenter('tr', { granularity: 'grapheme' });
const emoji = /^(?:\p{RGI_Emoji}|\p{Emoji_Presentation}\uFE0F|[0-9#*]\u20E3)$/v;
const hidden = /[\p{Cf}\p{Cc}\p{Cs}\p{Co}\p{Cn}\p{Z}\p{Default_Ignorable_Code_Point}\u2800]/u;
const fail = code => { throw new SharedLoginError(code); };
function checkVisible(name) {
  const parts = Array.from(segmenter.segment(name), part => part.segment);
  if (parts.some(part => /^(?:\p{M}| \p{M})/u.test(part))
    || hidden.test(parts.filter(part => !emoji.test(part)).join('').replace(/ /gu, ''))) fail('deceptive_nickname');
  return parts;
}
function validateNickname(name) {
  if (typeof name !== 'string') fail('invalid_nickname');
  // Validate BEFORE NFKC as well: NBSP/hidden input must not turn into valid spaces.
  checkVisible(name);
  const displayName = name.normalize('NFKC').trim().replace(/ +/gu, ' ');
  if (checkVisible(displayName).filter(part => part !== ' ').length < 2) fail('nickname_too_short');
  return { displayName, nameKey: displayName.toLocaleLowerCase('tr-TR') };
}
function validatePassword(password) {
  if (typeof password !== 'string' || /\s/u.test(password)
    || Array.from(password).length < 8 || Array.from(password).length > 64) fail('invalid_password_format');
  return password;
}
function toAuthHash(auth) {
  if (typeof auth !== 'string' || !auth) fail('missing_haxball_auth');
  return sha256(auth);
}

function createSharedAccountService({ url = process.env.SUPABASE_URL,
  key = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY,
  fetchImpl = globalThis.fetch, timeoutMs = 10000 } = {}) {
  if (!url || !key || typeof fetchImpl !== 'function') fail('supabase_configuration_missing');
  const base = url.replace(/\/+$/u, '');
  const knownErrors = new Set(['session_binding_changed', 'already_protected', 'pending_or_protected',
    'account_not_found', 'auth_bound_to_other_protected_account', 'protected_nick_not_found',
    'not_authenticated_or_protected', 'claim_not_pending', 'invalid_language', 'invalid_identity',
    'credential_protocol_not_activated', 'credential_protocol_upgrade_required',
    'credential_operation_busy', 'credential_operation_stale', 'credential_operation_expired',
    'credential_manual_repair_required', 'invalid_credential_operation']);
  function current(context) { if (context?.isCurrent && !context.isCurrent()) fail('stale_session'); }
  async function request(path, method, body, context) {
    current(context);
    let result;
    try {
      result = await fetchJson(fetchImpl, `${base}${path}`, { method,
        headers: { apikey: key, ...(!key.startsWith('sb_') ? { Authorization: `Bearer ${key}` } : {}),
          'Content-Type': 'application/json', Accept: 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }, { timeoutMs, errorFactory: code => new SharedLoginError(code) });
    } catch (error) {
      if (error?.code === 'request_timeout') throw error;
      fail('network_error');
    }
    current(context);
    const { response, payload } = result;
    if (!response.ok) {
      // Never attach provider bodies/messages/passwords to an Error or log.
      if (response.status === 429) fail('rate_limited');
      if ([401, 403].includes(response.status)) fail('service_credentials_invalid');
      if (path.startsWith('/auth/v1/token') && response.status === 400) fail('invalid_credentials');
      if ([400, 422].includes(response.status)
        && ['weak_password', 'password_does_not_meet_requirements'].includes(payload?.code)) fail('WEAK_PASSWORD');
      if (payload?.code === '23505') fail('nickname_taken');
      if (knownErrors.has(payload?.message)) fail(payload.message);
      fail('backend_request_failed');
    }
    return payload;
  }
  const rpc = (name, body, context) => request(`/rest/v1/rpc/${name}`, 'POST', body, context);
  const admin = (path, method, body, context) => request(`/auth/v1/admin/${path}`, method, body, context);
  async function credentialOperation(context, kind, operation) {
    if (!isUuid(context.uid)) fail('invalid_uid');
    const name = context.nick === undefined ? { nameKey: '', displayName: '' } : validateNickname(context.nick);
    const lock = await rpc('hb_credential_begin', { p_uid: context.uid, p_auth_hash: toAuthHash(context.auth),
      p_kind: kind, p_name_key: name.nameKey, p_display_name: name.displayName }, context);
    if (lock?.version !== 2 || lock.uid !== context.uid || !isUuid(lock.token)
      || typeof lock.fence !== 'string' || !/^[1-9][0-9]*$/u.test(lock.fence)) fail('invalid_credential_operation');
    const scope = { p_uid: context.uid, p_token: lock.token, p_fence: lock.fence };
    const call = (method, params = {}) => rpc(method, { ...params, ...scope }, context);
    let authRejected = false;
    try {
      return await operation({ call, async updateAuth(password) {
        if (await call('hb_credential_mark_auth') !== true) fail('invalid_credential_operation');
        try { await admin(`users/${context.uid}`, 'PUT', { password }, context); }
        catch (error) { authRejected = error.code === 'WEAK_PASSWORD'; throw error; }
      } });
    } catch (error) {
      // Cleanup is token/fence guarded, even after the player leaves. Never
      // release an uncertain Auth mutation: SQL leaves it blocked for an admin.
      await rpc('hb_credential_release', { ...scope, p_auth_rejected: authRejected }).catch(() => {});
      throw error;
    }
  }
  async function lookup(context) {
    const { displayName, nameKey } = validateNickname(context.nick), authHash = toAuthHash(context.auth);
    const result = await rpc('hb_login_lookup', { p_auth_hash: authHash, p_name_key: nameKey }, context);
    if (!['authenticated', 'password_required', 'pending', 'unregistered'].includes(result?.status)
      || result.status !== 'unregistered' && !isUuid(result.uid)) fail('unknown_login_status');
    return { ...result, displayName, nameKey, authHash };
  }
  async function touch(info, context) {
    const result = await rpc('hb_account_touch', { p_uid: info.uid, p_auth_hash: info.authHash,
      p_display_name: info.displayName }, context);
    if (result?.uid !== info.uid || !['tr', 'en'].includes(result.language)) fail('identity_mismatch');
    return { status: 'authenticated', uid: result.uid, language: result.language, newAccount: false };
  }
  async function join(context) {
    if (typeof context.conn !== 'string' || !context.conn) fail('missing_haxball_conn');
    const info = await lookup(context);
    if (['password_required', 'pending'].includes(info.status)) return info;
    if (info.status === 'authenticated') return touch(info, context);
    const email = `hb-${randomUUID().replace(/-/gu, '')}@players.invalid`;
    const created = await admin('users', 'POST', { email, password: randomBytes(32).toString('base64url'), email_confirm: true }, context);
    const uid = created?.id ?? created?.user?.id;
    if (!isUuid(uid)) fail('auth_user_create_failed');
    const language = String(context.flag).toLowerCase() === 'tr' ? 'tr' : 'en';
    // Unknown HTTP outcomes must never delete a possibly committed Auth UID.
    const result = await rpc('hb_account_create', { p_uid: uid, p_email: email,
      p_auth_hash: info.authHash, p_display_name: info.displayName, p_name_key: info.nameKey,
      p_language: language }, context);
    if (result?.status === 'created' && result.uid === uid) return { status: 'authenticated', uid, language, newAccount: true };
    if (['existing', 'nickname_taken'].includes(result?.status)) {
      // Only the UID created by this request and explicitly NOT claimed by SQL.
      await admin(`users/${uid}`, 'DELETE', undefined, context).catch(() => {});
      const resolved = await lookup(context);
      if (resolved.status === 'authenticated') return touch(resolved, context);
      if (['password_required', 'pending'].includes(resolved.status)) return resolved;
    }
    fail('registration_race_check_failed');
  }
  async function consumeManualAttempt(context) {
    const info = await lookup(context);
    if (typeof context.conn !== 'string' || !context.conn) fail('missing_haxball_conn');
    const allowed = await rpc('hb_attempt_consume', { p_auth_hash: info.authHash,
      p_nick_hash: sha256(info.nameKey), p_conn_hash: sha256(context.conn) }, context);
    if (allowed !== true) fail('rate_limited');
    return info;
  }
  async function registerPassword(context) {
    validatePassword(context.password);
    if (!isUuid(context.uid)) fail('invalid_uid');
    const info = await consumeManualAttempt(context);
    if (info.status !== 'authenticated' || info.uid !== context.uid) fail('login_required');
    return credentialOperation(context, 'register', async lease => {
      await lease.updateAuth(context.password);
      if (await lease.call('hb_credential_finish', { p_copy: context.password }) !== true) fail('invalid_credential_operation');
      return { uid: info.uid, status: 'protected' };
    });
  }
  async function authenticateByEmail(email, password, uid, context) {
    if (typeof email !== 'string' || !email || !isUuid(uid)) fail('identity_mismatch');
    const result = await request('/auth/v1/token?grant_type=password', 'POST', { email, password }, context);
    if (result?.user?.id !== uid) fail('invalid_credentials');
  }
  async function loginPassword(context) {
    validatePassword(context.password);
    const info = await consumeManualAttempt(context);
    if (!info.uid || info.status === 'pending' || info.status === 'unregistered') fail('account_not_protected');
    return credentialOperation({ ...context, uid: info.uid }, 'login', async lease => {
      const email = info.email ?? (await verifyBinding({ ...context, uid: info.uid })).email;
      await authenticateByEmail(email, context.password, info.uid, context);
      const result = await lease.call('hb_credential_login_finish', { p_name_key: info.nameKey, p_copy: context.password });
      if (result?.uid !== info.uid || result.status !== 'authenticated') fail('identity_mismatch');
      return result;
    });
  }
  async function verifyBinding(context) {
    if (!isUuid(context.uid)) fail('invalid_uid');
    const result = await rpc('hb_account_email_get', { p_uid: context.uid, p_auth_hash: toAuthHash(context.auth) }, context);
    if (typeof result?.email !== 'string' || !result.email) fail('identity_mismatch');
    return result;
  }
  async function getSavedPassword(context) {
    return credentialOperation(context, 'read', async lease => {
      const data = await verifyBinding(context);
      const password = await lease.call('hb_credential_copy_get');
      if (typeof password !== 'string' || !password) fail('password_copy_missing');
      await authenticateByEmail(data.email, password, context.uid, context);
      if (await lease.call('hb_credential_read_finish') !== true) fail('invalid_credential_operation');
      return password;
    });
  }
  async function changePassword(context) {
    validatePassword(context.newPassword);
    return credentialOperation(context, 'change', async lease => {
      const data = await verifyBinding(context);
      const oldPassword = await lease.call('hb_credential_copy_get');
      if (typeof oldPassword !== 'string' || !oldPassword) fail('password_copy_missing');
      await authenticateByEmail(data.email, oldPassword, context.uid, context);
      await lease.updateAuth(context.newPassword);
      if (await lease.call('hb_credential_finish', { p_copy: context.newPassword }) !== true) fail('invalid_credential_operation');
      return { uid: context.uid, status: 'password_changed' };
    });
  }
  async function setLanguage(context) {
    if (!['tr', 'en'].includes(context.language)) fail('invalid_language');
    if (!isUuid(context.uid)) fail('invalid_uid');
    if (await rpc('hb_language_set', { p_uid: context.uid, p_auth_hash: toAuthHash(context.auth),
      p_language: context.language }, context) !== true) fail('identity_mismatch');
    return { uid: context.uid, language: context.language };
  }
  return { lookup, join, registerPassword, loginPassword, getSavedPassword, changePassword,
    setLanguage, consumeManualAttempt, verifyBinding };
}
module.exports = { createSharedAccountService, SharedLoginError, validateNickname, validatePassword, sha256, isUuid };
