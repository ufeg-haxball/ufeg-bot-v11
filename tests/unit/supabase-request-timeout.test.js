const test = require('node:test');
const assert = require('node:assert/strict');
const { fetchJson } = require('../../src/services/supabase/fetch-json');
const { createPlayerAccountRepository } = require('../../src/services/supabase/player-account.repository');
const { createPostgresDocumentStore } = require('../../src/services/supabase/postgres-document.store');

test('Supabase deadline aborts a connection which never returns headers', async () => {
  let signal;
  await assert.rejects(fetchJson(async (_url, options) => {
    signal = options.signal; return new Promise(() => {});
  }, 'https://example.invalid', {}, { timeoutMs: 20 }), { code: 'request_timeout' });
  assert.equal(signal.aborted, true);
});

test('Supabase deadline covers a stalled JSON body', async () => {
  await assert.rejects(fetchJson(async () => ({ json: () => new Promise(() => {}) }),
    'https://example.invalid', {}, { timeoutMs: 20 }), { code: 'request_timeout' });
});

test('football document reads are bounded without any identity fallback', async () => {
  const repository = createPlayerAccountRepository({ requestTimeoutMs: 20,
    config: { key: 'sb_secret_test', url: 'https://example.invalid' },
    documentStore: createPostgresDocumentStore({ pool: { on() {}, async query() {
      throw Object.assign(new Error('Query read timeout'), { code: '57014' });
    } } }) });
  await assert.rejects(repository.getStatLeaderboard('goals'), { code: 'request_timeout' });
});
