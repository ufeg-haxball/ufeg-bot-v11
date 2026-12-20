const { createPlayerAccountRepository } = require('../../src/services/supabase/player-account.repository');
const { randomUUID } = require('node:crypto');
const { sha256, createSharedAccountService } = require('../../src/services/supabase/shared-account.service');

function createSupabaseFixture({ beforeRequest = () => null, credentialProtocolActivated = true } = {}) {
  let sequence = 0, clock = Date.now();
  const profiles = new Map(), authLinks = new Map(), claims = new Map(), copies = new Map(), throttles = new Map();
  const operations = new Map();
  const memberships = new Map();
  const root = {};
  const accounts = new Map();
  const requests = [];
  const read = path => path.split('/').filter(Boolean).reduce((value, key) => value?.[key], root) ?? null;
  const write = (path, value) => {
    const keys = path.split('/').filter(Boolean);
    let node = root;
    for (const key of keys.slice(0, -1)) node = node[key] ??= {};
    if (value === null) delete node[keys.at(-1)];
    else node[keys.at(-1)] = structuredClone(value);
  };
  const response = (status, value) => ({ ok: status >= 200 && status < 300, status,
    async json() { return structuredClone(value); }, async text() { return JSON.stringify(value); } });
  const fetchImpl = async (url, options) => {
    requests.push({ url, method: options.method, headers: options.headers });
    const body = JSON.parse(options.body ?? '{}');
    requests.at(-1).documentPath = body.p_path;
    const override = await beforeRequest({ url, options, body, root, read, write });
    if (override) return override;
    const path = new URL(url).pathname;
    if (path.endsWith('/auth/v1/admin/users') && options.method === 'POST') {
      if (accounts.has(body.email)) return response(422, { code: 'email_exists' });
      const uid = randomUUID(); sequence++;
      accounts.set(body.email, { uid, password: body.password });
      return response(200, { id: uid });
    }
    if (path.endsWith('/auth/v1/token')) {
      const account = accounts.get(body.email);
      if (!account || account.password !== body.password) return response(400, { code: 'invalid_credentials' });
      return response(200, { user: { id: account.uid }, access_token: 'token' });
    }
    if (path.includes('/auth/v1/admin/users/')) {
      const uid = path.split('/').at(-1);
      const account = [...accounts.values()].find(value => value.uid === uid);
      if (options.method === 'DELETE') {
        for (const [email, value] of accounts) if (value.uid === uid) accounts.delete(email);
        return response(200, {});
      }
      if (body.email) {
        if (accounts.has(body.email) && accounts.get(body.email).uid !== uid) return response(422, { code: 'email_exists' });
        for (const [email, value] of accounts) if (value.uid === uid) accounts.delete(email);
        accounts.set(body.email, account);
      }
      if (body.password) account.password = body.password;
      return response(200, { id: uid });
    }
    const name = path.split('/').at(-1);
    if (name.startsWith('hb_')) return sharedRpc(name, body);
    if (name === 'room_document_get') return response(200, read(body.p_path));
    if (name === 'room_document_apply') {
      for (const [key, value] of Object.entries(body.p_changes)) write(key, value);
      return response(204, null);
    }
    if (name === 'room_document_compare_apply') {
      if (Object.entries(body.p_expected).some(([key, value]) => JSON.stringify(read(key)) !== JSON.stringify(value))) return response(200, false);
      for (const [key, value] of Object.entries(body.p_changes)) write(key, value);
      return response(200, true);
    }
    if (name === 'room_document_cas') {
      if (JSON.stringify(read(body.p_path)) !== JSON.stringify(body.p_expected)) return response(200, false);
      write(body.p_path, body.p_value);
      return response(200, true);
    }
    throw new Error(`Unexpected request: ${url}`);
  };
  function sharedRpc(name, p, internal = false) {
    const error = message => response(400, { code: 'P0001', message });
    if (name.startsWith('hb_credential_')) return credentialRpc(name, p);
    if (!internal && name.startsWith('hb_password_')) return error('credential_protocol_upgrade_required');
    const link = authLinks.get(p.p_auth_hash);
    const owns = () => link?.uid === p.p_uid && !link.revoked;
    if (name === 'hb_premium_get_by_auth') {
      return response(200, Object.fromEntries(p.p_auth_hashes.flatMap(hash => {
        const entry = authLinks.get(hash);
        return entry && !entry.revoked ? [[hash, memberships.get(entry.uid) ?? 0]] : [];
      })));
    }
    if (name === 'hb_premium_get_for_auth') {
      if (p.p_expected_uid && (!link || link.revoked || link.uid !== p.p_expected_uid)) return error('session_binding_changed');
      return response(200, link && !link.revoked ? memberships.get(link.uid) ?? 0 : 0);
    }
    if (['hb_premium_extend_by_auth','hb_premium_revoke_by_auth','hb_premium_set_days_by_auth'].includes(name)) {
      if (!link || link.revoked) return error('auth_account_not_found');
      const expiry = name === 'hb_premium_revoke_by_auth' ? 0
        : (name === 'hb_premium_set_days_by_auth' ? clock : Math.max(memberships.get(link.uid) ?? 0, clock))
          + p.p_days * 86400000;
      memberships.set(link.uid, expiry);
      return response(200, expiry);
    }
    if (name === 'hb_login_lookup') {
      const claim = claims.get(p.p_name_key), linkedUid = link && !link.revoked ? link.uid : null;
      if (claim?.state === 'pending') return response(200, { status: 'pending', uid: claim.uid });
      if (claim && claim.uid !== linkedUid) return response(200, { status: 'password_required', uid: claim.uid, email: profiles.get(claim.uid).auth_email });
      if (linkedUid) return response(200, { status: 'authenticated', uid: linkedUid, language: profiles.get(linkedUid).language });
      return response(200, { status: 'unregistered' });
    }
    if (name === 'hb_account_create') {
      if (claims.has(p.p_name_key)) return response(200, { status: 'nickname_taken' });
      if (link && !link.revoked) return response(200, { status: 'existing', uid: link.uid });
      if (accounts.get(p.p_email)?.uid !== p.p_uid) return error('auth_user_not_found');
      profiles.set(p.p_uid, { uid: p.p_uid, auth_email: p.p_email, last_display_name: p.p_display_name,
        language: p.p_language, password_protected: false });
      authLinks.set(p.p_auth_hash, { uid: p.p_uid, revoked: false });
      return response(200, { status: 'created', uid: p.p_uid });
    }
    if (name === 'hb_account_touch') {
      if (!owns()) return error('session_binding_changed');
      profiles.get(p.p_uid).last_display_name = p.p_display_name;
      return response(200, { uid: p.p_uid, language: profiles.get(p.p_uid).language });
    }
    if (name === 'hb_account_email_get') {
      if (!owns()) return error('session_binding_changed');
      return response(200, { email: profiles.get(p.p_uid).auth_email });
    }
    if (name === 'hb_password_begin') {
      if (!owns()) return error('session_binding_changed');
      if (profiles.get(p.p_uid).password_protected) return error('already_protected');
      if ([...claims.values()].some(c => c.uid === p.p_uid)) return error('pending_or_protected');
      if (claims.has(p.p_name_key)) return response(409, { code: '23505' });
      const token = randomUUID();
      claims.set(p.p_name_key, { uid: p.p_uid, display_name: p.p_display_name, state: 'pending', claim_token: token });
      return response(200, { token });
    }
    if (name === 'hb_password_finish') {
      if (!owns()) return error('session_binding_changed');
      const claim = [...claims.values()].find(c => c.uid === p.p_uid && c.state === 'pending' && c.claim_token === p.p_token);
      if (!claim) return error('claim_not_pending');
      claim.state = 'active'; claim.claim_token = null;
      profiles.get(p.p_uid).password_protected = true; copies.set(p.p_uid, p.p_password_copy);
      return response(200, true);
    }
    if (name === 'hb_password_cancel') {
      const pair = [...claims].find(([, c]) => c.uid === p.p_uid && c.state === 'pending' && c.claim_token === p.p_token);
      if (pair) claims.delete(pair[0]);
      return response(200, Boolean(pair));
    }
    if (name === 'hb_password_rebind') {
      const claim = claims.get(p.p_name_key);
      if (claim?.uid !== p.p_uid || claim.state !== 'active') return error('protected_nick_not_found');
      const other = authLinks.get(p.p_new_auth_hash);
      if (other && !other.revoked && other.uid !== p.p_uid && profiles.get(other.uid).password_protected) return error('auth_bound_to_other_protected_account');
      for (const l of authLinks.values()) if (l.uid === p.p_uid) l.revoked = true;
      authLinks.set(p.p_new_auth_hash, { uid: p.p_uid, revoked: false });
      copies.set(p.p_uid, p.p_password_copy);
      return response(200, { uid: p.p_uid, status: 'authenticated' });
    }
    if (name === 'hb_password_copy_get' || name === 'hb_password_copy_set') {
      if (!owns() || !profiles.get(p.p_uid).password_protected) return error('not_authenticated_or_protected');
      if (name.endsWith('_get')) return response(200, copies.get(p.p_uid) ?? null);
      copies.set(p.p_uid, p.p_copy); return response(200, true);
    }
    if (name === 'hb_language_set') {
      if (!owns()) return error('session_binding_changed');
      profiles.get(p.p_uid).language = p.p_language; return response(200, true);
    }
    if (name === 'hb_attempt_consume') {
      let allowed = true;
      for (const [scope, hash] of [['auth', p.p_auth_hash], ['nick', p.p_nick_hash], ['conn', p.p_conn_hash]]) {
        const key = scope + ':' + hash, previous = throttles.get(key);
        const count = previous && clock - previous.started <= 60000 ? { ...previous, attempts: previous.attempts + 1 } : { started: clock, attempts: 1 };
        throttles.set(key, count); if (count.attempts > 5) allowed = false;
      }
      return response(200, allowed);
    }
    throw new Error('Unexpected shared RPC: ' + name);
  }
  async function credentialRpc(name, p) {
    const error = message => response(400, { code: 'P0001', message });
    const own = () => authLinks.get(p.p_auth_hash)?.uid === p.p_uid && !authLinks.get(p.p_auth_hash).revoked;
    const delegate = (method, args) => sharedRpc(method, args, true);
    let op = operations.get(p.p_uid);
    if (name === 'hb_credential_begin') {
      if (!credentialProtocolActivated) return error('credential_protocol_not_activated');
      if (!profiles.has(p.p_uid)) return error('account_not_found');
      if (p.p_kind === 'login') {
        if (claims.get(p.p_name_key)?.uid !== p.p_uid || claims.get(p.p_name_key)?.state !== 'active') return error('protected_nick_not_found');
      } else {
        if (!own()) return error('session_binding_changed');
        if (['read', 'change'].includes(p.p_kind) && !profiles.get(p.p_uid).password_protected) return error('not_authenticated_or_protected');
      }
      if (op?.state === 'manual' || op?.state === 'auth_inflight' && op.updated_at <= clock - 60000) return error('credential_manual_repair_required');
      if (op?.state === 'auth_inflight') return error('credential_operation_busy');
      if (op?.state === 'prepared') {
        if (op.expires_at > clock) return error('credential_operation_busy');
        if (op.kind === 'register') delegate('hb_password_cancel', { p_uid: p.p_uid, p_token: op.claim_token });
      }
      let claimToken = null;
      if (p.p_kind === 'register') {
        const result = delegate('hb_password_begin', p);
        if (!result.ok) return result;
        claimToken = (await result.json()).token;
      }
      op = { uid: p.p_uid, token: randomUUID(), fence: String(Number(op?.fence || 0) + 1),
        kind: p.p_kind, auth_hash: p.p_auth_hash, state: 'prepared', claim_token: claimToken, expires_at: clock + 60000 };
      operations.set(p.p_uid, op);
      return response(200, { uid: p.p_uid, token: op.token, fence: op.fence, version: 2 });
    }
    if (!op || !p.p_token || op.token !== p.p_token || op.fence !== p.p_fence) {
      return name === 'hb_credential_release' ? response(200, { status: 'stale' }) : error('credential_operation_stale');
    }
    const release = () => { Object.assign(op, { state: 'idle', token: null, claim_token: null, expires_at: null }); };
    if (name === 'hb_credential_release') {
      if (op.state === 'prepared' || op.state === 'auth_inflight' && p.p_auth_rejected === true) {
        if (op.kind === 'register') delegate('hb_password_cancel', { p_uid: p.p_uid, p_token: op.claim_token });
        release(); return response(200, { status: 'released' });
      }
      if (op.state === 'auth_inflight') op.state = 'manual';
      return response(200, { status: 'manual' });
    }
    const expectedState = name === 'hb_credential_finish' ? 'auth_inflight' : 'prepared';
    if (op.state !== expectedState) return error('credential_operation_stale');
    if (op.state === 'prepared' && op.expires_at <= clock) return error('credential_operation_expired');
    if (name === 'hb_credential_copy_get') {
      if (!['read', 'change'].includes(op.kind)) return error('invalid_credential_operation');
      return delegate('hb_password_copy_get', { p_uid: p.p_uid, p_auth_hash: op.auth_hash });
    }
    if (name === 'hb_credential_mark_auth') {
      if (!['register', 'change'].includes(op.kind)) return error('invalid_credential_operation');
      op.state = 'auth_inflight'; op.updated_at = clock; op.expires_at = null; return response(200, true);
    }
    if (name === 'hb_credential_read_finish') {
      if (op.kind !== 'read') return error('invalid_credential_operation');
      release(); return response(200, true);
    }
    let result;
    if (name === 'hb_credential_finish' && op.kind === 'register') {
      result = delegate('hb_password_finish', { p_uid: p.p_uid, p_auth_hash: op.auth_hash,
        p_token: op.claim_token, p_password_copy: p.p_copy });
    } else if (name === 'hb_credential_finish' && op.kind === 'change') {
      result = delegate('hb_password_copy_set', { p_uid: p.p_uid, p_auth_hash: op.auth_hash, p_copy: p.p_copy });
    } else if (name === 'hb_credential_login_finish' && op.kind === 'login') {
      result = delegate('hb_password_rebind', { p_uid: p.p_uid, p_name_key: p.p_name_key,
        p_new_auth_hash: op.auth_hash, p_password_copy: p.p_copy });
    } else return error('invalid_credential_operation');
    if (result.ok) release();
    return result;
  }
  const createRepository = () => createPlayerAccountRepository({
    config: { url: 'https://example.supabase.co', key: 'sb_secret_test' }, fetchImpl,
    // Fake only the SQL boundary; identity still traverses the HTTP contract.
    documentStore: { async rpc(name, body) {
      const result = await fetchImpl(`https://example.supabase.co/rest/v1/rpc/${name}`, {
        method: 'POST', headers: { apikey: 'sb_secret_test' }, body: JSON.stringify(body) });
      if (!result.ok) throw Object.assign(new Error('database_error'), { code: 'database_error' });
      return result.json();
    } },
  });
  const createSharedService = () => createSharedAccountService({ url: 'https://example.supabase.co', key: 'sb_secret_test', fetchImpl });
  return { root, accounts, requests, read, write, createRepository, createSharedService, fetchImpl,
    profiles, authLinks, claims, copies, throttles, operations, memberships,
    advance: ms => { clock += ms; }, repository: createRepository() };
}

module.exports = { createSupabaseFixture };
