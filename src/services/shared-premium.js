'use strict';
// Public operations use HaxBall auth. Provider UUIDs stay inside persistence.
const { createHash } = require('node:crypto');
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const failure = code => Object.assign(new Error(code), { code });
function authHash(auth) {
  if (typeof auth !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/u.test(auth)) throw failure('invalid_premium_auth');
  return createHash('sha256').update(auth).digest('hex');
}
function expiryValue(value) {
  if (!Number.isSafeInteger(value) || value < 0) throw failure('invalid_premium_response');
  return value;
}

function createSharedPremiumService({ url = process.env.SUPABASE_URL,
  key = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY,
  fetchImpl = globalThis.fetch, timeoutMs = 10000 } = {}) {
  let base;
  try { base = new URL(url); } catch { throw failure('premium_configuration_missing'); }
  if (!key || (base.protocol !== 'https:' && !(base.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(base.hostname)))) {
    throw failure('premium_configuration_missing');
  }
  async function rpc(name, args) {
    const abort = new AbortController();
    let timer;
    try {
      return await Promise.race([
        new Promise((_, reject) => { timer = setTimeout(() => { abort.abort(); reject(failure('premium_timeout')); }, timeoutMs); }),
        (async () => {
          const response = await fetchImpl(`${base.origin}/rest/v1/rpc/${name}`, {
            method: 'POST', signal: abort.signal,
            headers: { apikey: key, ...(!key.startsWith('sb_') ? { Authorization: `Bearer ${key}` } : {}),
              'Content-Type': 'application/json' }, body: JSON.stringify(args),
          });
          if (!response.ok) {
            // Only stable application codes may escape; never provider bodies.
            let error;
            try { error = JSON.parse(await response.text()); } catch { /* generic error below */ }
            throw failure(['auth_account_not_found', 'session_binding_changed'].includes(error?.message)
              ? error.message : 'premium_request_failed');
          }
          return JSON.parse(await response.text());
        })(),
      ]);
    } catch (error) {
      throw failure(['premium_timeout', 'premium_request_failed', 'auth_account_not_found',
        'session_binding_changed'].includes(error?.code) ? error.code : 'premium_request_failed');
    } finally { clearTimeout(timer); }
  }
  return {
    async getMany(auths) {
      if (!Array.isArray(auths)) throw failure('invalid_premium_auth');
      const unique = [...new Set(auths)];
      if (unique.length > 100) throw failure('invalid_premium_auth');
      const hashes = unique.map(authHash);
      if (!unique.length) return {};
      const data = await rpc('hb_premium_get_by_auth', { p_auth_hashes: hashes });
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw failure('invalid_premium_response');
      return Object.fromEntries(unique.map((auth, index) => [auth, expiryValue(data[hashes[index]] ?? 0)]));
    },
    async get(auth, expectedAccount) {
      const hash = authHash(auth);
      if (expectedAccount !== undefined && !uuid(expectedAccount)) throw failure('invalid_premium_account');
      return expiryValue(await rpc('hb_premium_get_for_auth', { p_auth_hash: hash,
        ...(expectedAccount === undefined ? {} : { p_expected_uid: expectedAccount }) }));
    },
    async extend(auth, days) {
      const hash = authHash(auth);
      if (!Number.isInteger(days) || days < 1 || days > 3650) throw failure('invalid_premium_grant');
      return expiryValue(await rpc('hb_premium_extend_by_auth', { p_auth_hash: hash, p_days: days }));
    },
    async set(auth, days) {
      const hash = authHash(auth);
      if (!Number.isInteger(days) || days < 1 || days > 3650) throw failure('invalid_premium_grant');
      return expiryValue(await rpc('hb_premium_set_days_by_auth', { p_auth_hash: hash, p_days: days }));
    },
    async revoke(auth) {
      return expiryValue(await rpc('hb_premium_revoke_by_auth', { p_auth_hash: authHash(auth) }));
    },
  };
}

// Snapshot refreshed after verified login or a successful in-room owner grant.
// External changes/expiration are picked up at next login; no background polling.
const bindings = new Map();
function setPremiumAuth(auth, uid, expiresAt) { bindings.set(auth, { uid, active: expiresAt > Date.now() }); }
function isSharedPremiumAuth(auth) { return bindings.get(auth)?.active === true; }
function clearPremiumAuth(auth) { bindings.delete(auth); }
module.exports = { createSharedPremiumService, setPremiumAuth, isSharedPremiumAuth, clearPremiumAuth };
