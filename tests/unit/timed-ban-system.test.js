const test = require("node:test");
const assert = require("node:assert/strict");
const { createTimedBanSystem } = require("../../src/room/players/timed-ban.system");
const { createPlayerAccessSystem } = require("../../src/room/players/player-access.system");
const { hashBanConnection } = require('../../src/room/players/ban-connection');

test('IP bans snapshot the native connection before departure without publishing raw IP or its hash', async t => {
  const journal = memoryJournal(), reports = [];
  const player = { id: 7, auth: 'auth-7', conn: 'native-private-ip' };
  let session = { uid: 'u7', conn: 'randomized-test-ip', language: 'tr' };
  const f = fixture([], journal, {
    getRoom: () => room, getSession: () => session, onBanApplied: report => reports.push(report),
  });
  const room = { players: [player], addAuthBan: () => [1], removeBan() {}, kickPlayer() {} };
  t.after(() => f.system.finalize());
  const applying = f.system.banUser(record);
  room.players.length = 0; session = null;
  await applying;
  const identity = { auth: 'new-auth', uid: 'new-account', conn: 'native-private-ip' };
  assert.equal((await f.system.getActiveBan(identity)).banTime, record.banTime);
  assert.equal(await f.system.getActiveBan({ conn: 'different-ip' }), null);
  assert.equal(await f.system.getActiveBan({ conn: 'randomized-test-ip' }), null);
  assert.equal(await f.system.getActiveBan({}), null);
  const state = await journal.load();
  assert.equal(state.bans[0].connHash, hashBanConnection(identity.conn));
  for (const data of [state, f.saved, reports]) assert.equal(JSON.stringify(data).includes(identity.conn), false);
  assert.equal(JSON.stringify(reports).includes(state.bans[0].connHash), false);
  assert.equal(JSON.stringify(reports).includes('connHash'), false);
});

for (const source of ['journal-offline', 'repository']) {
  test(`IP bans survive restart using ${source}`, async t => {
    const journal = memoryJournal();
    const first = fixture([], journal);
    if (source === 'journal-offline') first.repository.saveTimedBan = async () => { throw new Error('offline'); };
    await first.system.banUser({ ...record, connHash: hashBanConnection('ip-a') });
    const records = first.saved;
    await first.system.finalize();
    const second = fixture(source === 'repository' ? records : [], source === 'repository' ? undefined : journal);
    t.after(() => second.system.finalize());
    if (source === 'journal-offline') second.repository.listTimedBans = async () => { throw new Error('offline'); };
    assert.equal((await second.system.getActiveBan({ auth: 'new', uid: 'new', conn: 'ip-a' })).banTime, record.banTime);
  });
}

for (const removal of ['expiry', 'unban', 'clearAll']) {
  test(`${removal} releases the IP ban and keeps it released after restart`, async t => {
    const journal = memoryJournal(), f = fixture([], journal);
    await f.system.banUser({ ...record, connHash: hashBanConnection('ip-a') });
    if (removal === 'expiry') {
      f.setTime(record.banTime);
      assert.equal(await f.system.getActiveBan({ conn: 'ip-a' }), null, 'deadline is honored even before timer cleanup');
      [...f.timers].find(timer => timer.delay === record.banTime - 1_000_000).callback();
      await new Promise(resolve => setImmediate(resolve));
    } else if (removal === 'unban') await f.system.unbanUser(record.auth);
    else await f.system.clearAll();
    assert.equal(await f.system.getActiveBan({ conn: 'ip-a' }), null);
    await f.system.finalize();
    const restored = fixture([], journal);
    t.after(() => restored.system.finalize());
    assert.equal(await restored.system.getActiveBan({ conn: 'ip-a' }), null);
  });
}

test('removing one ban cannot release an IP still covered by another active ban', async t => {
  const f = fixture(); t.after(() => f.system.finalize());
  const connHash = hashBanConnection('ip-a');
  await f.system.banUser({ ...record, connHash });
  await f.system.banUser({ ...record, auth: 'other-auth', uid: 'other-uid', connHash });
  await f.system.unbanUser(record.auth);
  assert.equal((await f.system.getActiveBan({ conn: 'ip-a' })).auth, 'other-auth');
  await f.system.unbanUser('other-auth');
  assert.equal(await f.system.getActiveBan({ conn: 'ip-a' }), null);
});

test('refreshing or extending an offline ban preserves its connection and does not extend duplicate deadlines', async t => {
  const f = fixture(); t.after(() => f.system.finalize());
  await f.system.banUser(record);
  await f.system.banUser({ ...record, connHash: hashBanConnection('ip-a') });
  assert.equal((await f.system.getActiveBan({ conn: 'ip-a' })).banTime, record.banTime);
  await f.system.banUser({ ...record, banTime: record.banTime + 1000 });
  assert.equal((await f.system.getActiveBan({ conn: 'ip-a' })).banTime, record.banTime + 1000);
  assert.equal(f.saved.at(-1).connHash, hashBanConnection('ip-a'));
});

test('legacy bans and malformed optional connection fields still enforce auth and account bans', async t => {
  const f = fixture([{ ...record, connHash: 'invalid' }]);
  t.after(() => f.system.finalize());
  assert.equal((await f.system.getActiveBan({ auth: record.auth })).banTime, record.banTime);
  assert.equal((await f.system.getActiveBan({ uid: record.uid })).banTime, record.banTime);
  assert.equal(await f.system.getActiveBan({ auth: 'new-auth', conn: 'invalid' }), null);
});


function fixture(records = [], journal, options = {}) {
  let time = 1_000_000, nextId = 1;
  const timers = new Set(), native = new Map(), saved = [], cleared = [], kicks = [];
  const repository = {
    async listTimedBans() { return records; },
    async saveTimedBan(record) { saved.push(record); },
    async clearTimedBan(record) { cleared.push(record); return true; },
  };
  const player = { id: 7, auth: "auth-7" };
  const room = { players: [player], addAuthBan(auth) { const id = nextId++; native.set(id, auth); return [id]; },
    removeBan(id) { native.delete(id); }, clearBans() { native.clear(); }, kickPlayer: (...args) => kicks.push(args) };
  const system = createTimedBanSystem({ getRoom: () => room, getRepository: () => repository,
    getSession: () => ({ uid: "u7", language: "tr" }), now: () => time,
    journal,
    scheduleTimeout(callback, delay) { const timer = { callback, delay }; timers.add(timer); return timer; },
    cancelTimeout: (timer) => timers.delete(timer), ...options });
  return { system, repository, timers, native, saved, cleared, kicks, setTime: (value) => { time = value; } };
}

const record = { uid: "u7", auth: "auth-7", name: "Demo", banTime: 2_800_000,
  explainBan: "Vote ban", explainBanKey: "voteBan.kickReason" };

test('expired/revoked ban report markers do not accumulate over repeated bans',async()=>{
  const f=fixture();
  for(let i=0;i<150;i++){
    await f.system.banUser({...record,banTime:3_000_000+i});
    assert.equal(f.system.getResourceCounts().reported,1);
    await f.system.unbanUser(record.auth);assert.equal(f.system.getResourceCounts().reported,0);
  }
  assert.equal(f.system.getResourceCounts().bans,0);
  // The single persistence retry is shared, not one timer per historical ban.
  assert.ok(f.timers.size <= 1);
  await f.system.finalize();assert.equal(f.timers.size,0);
});

test('ban report snapshots survive departure, repeated ban attempts and journal recovery without new operation IDs', async () => {
  const journal = memoryJournal(), received = [];
  let session = { uid: 'u7', language: 'tr', login: true };
  const first = fixture([], journal, { getSession: () => session,
    getVerifiedDiscordAccount: () => ({ id: '123456789012345678', verified: true }),
    onBanApplied: report => received.push(report) });
  const request = { ...record, operationId: 'internal:private-uid', createdAt: 1000000 };
  const pending = first.system.banUser(request); session = null; await pending;
  await first.system.banUser(request);
  assert.equal(received.length, 1);
  assert.equal(received[0].language, 'tr');
  assert.equal(received[0].discordLinked, true);
  assert.equal(received[0].scope, 'v11 Football #1');
  assert.equal(JSON.stringify(received[0]).includes('private-uid'), false);
  first.system.finalize();
  const restored = [];
  const second = fixture([], journal, { onBanApplied: report => restored.push(report) });
  await second.system.ready();
  assert.equal(restored.length, 1);
  assert.equal(restored[0].operationId, received[0].operationId);
  assert.equal(restored[0].language, 'tr');
  second.system.finalize();
});

function memoryJournal() {
  let state = { bans: [], clears: [] };
  return { load: async () => structuredClone(state), save: async value => { state = structuredClone(value); } };
}

test('shutdown waits for an in-flight local ban journal write and the ban survives restart', async () => {
  const memory = memoryJournal();
  let release, started;
  const ready = new Promise(resolve => { started = resolve; });
  const journal = { load: memory.load, async save(value) {
    started(); await new Promise(resolve => { release = resolve; }); await memory.save(value);
  } };
  const first = fixture([], journal);
  const applying = first.system.banUser(record);
  await ready;
  const closing = first.system.finalize();
  assert.equal(first.system.finalize(), closing);
  let finished = false;
  closing.then(() => { finished = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(finished, false, 'shutdown cannot complete while the journal is still unwritten');
  release(); await applying; await closing;
  const second = fixture([], memory);
  try { assert.equal((await second.system.getActiveBan({ uid: 'u7' })).banTime, record.banTime); }
  finally { await second.system.finalize(); }
});

test('an unsaved Firebase ban is recovered locally while the backend is still offline', async () => {
  const journal = memoryJournal(), first = fixture([], journal);
  first.repository.saveTimedBan = async () => { throw new Error('offline'); };
  await first.system.banUser(record);
  assert.equal((await journal.load()).bans[0].persisted, false);
  first.system.finalize();
  const second = fixture([], journal);
  second.repository.listTimedBans = async () => { throw new Error('offline'); };
  assert.equal((await second.system.getActiveBan({ uid: 'u7' })).banTime, record.banTime);
  assert.equal(second.native.size, 1);
  second.system.finalize();
});

test('card bans are recorded immediately but the native kick waits for the display time', async () => {
  const f = fixture();
  await f.system.banUser({ ...record, enforceAt: 1_002_000 });
  assert.equal(f.native.size, 1);
  assert.equal(f.kicks.length, 0);
  const timer = [...f.timers].find(timer => timer.delay === 2000);
  f.setTime(1_002_000); timer.callback();
  assert.equal(f.kicks.length, 1);
  f.system.finalize();
});

test('unregistered auth-only bans survive journal restart and can be removed', async () => {
  const journal = memoryJournal();
  const first = fixture([], journal);
  await first.system.banUser({ ...record, uid: null, operationId: 'menu-auth-ban' });
  first.system.finalize();
  const second = fixture([], journal);
  await second.system.ready();
  const restored = await second.system.getActiveBan({ auth: record.auth });
  assert.equal(restored.uid, null);
  assert.equal(restored.banTime, record.banTime);
  assert.equal(second.native.size, 1);
  assert.equal((await second.system.unbanUser(record.auth, record.banTime, 'menu-auth-ban')).success, true);
  assert.equal(second.native.size, 0);
  second.system.finalize();
});

test('a stalled Firebase load cannot delay local ban enforcement', async () => {
  const f = fixture();
  let release;
  f.repository.listTimedBans = () => new Promise(resolve => { release = resolve; });
  const pending = f.system.banUser(record);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.native.size, 1);
  assert.equal(f.kicks.length, 1);
  assert.equal((await f.system.getActiveBan({ uid: 'u7' })).banTime, record.banTime);
  release([]); await pending;
  f.system.finalize();
});

test('offline unban tombstones prevent stale Firebase bans returning after restart', async () => {
  const journal = memoryJournal(), first = fixture([], journal);
  await first.system.banUser(record);
  first.repository.clearTimedBan = async () => { throw new Error('offline'); };
  const result = await first.system.clearAll();
  assert.equal(result.success, true); assert.equal(result.persisted, false);
  assert.equal(first.native.size, 0);
  first.system.finalize();
  const second = fixture([record], journal);
  await second.system.ready();
  assert.equal(second.native.size, 0);
  assert.equal(await second.system.getActiveBan({ uid: 'u7' }), null);
  await second.system.flush();
  assert.equal((await journal.load()).clears.length, 0);
  second.system.finalize();
});

test('clearAll cancels ban timers and clears both backend and room entries', async () => {
  const f = fixture(); await f.system.banUser(record);
  const timer = [...f.timers].find(item => item.delay === 30 * 60_000);
  const result = await f.system.clearAll();
  assert.equal(result.success, true); assert.equal(result.persisted, true);
  assert.equal(f.native.size, 0);
  assert.equal((await f.system.listActiveBans()).entries.length, 0);
  assert.equal(f.cleared.length, 1);
  assert.equal(f.timers.has(timer), false);
  f.system.finalize();
});

test('an old selection cannot remove a newer replacement ban', async () => {
  const f = fixture();
  await f.system.banUser({ ...record, operationId: 'first' });
  await f.system.banUser({ ...record, operationId: 'second', banTime: record.banTime + 1000 });
  assert.equal((await f.system.unbanUser(record.auth, record.banTime, 'first')).reason, 'stale_selection');
  assert.equal(f.native.size, 1);
  f.system.finalize();
});

test('red card bans use their own reason instead of the vote ban reason', async () => {
  const f = fixture();
  await f.system.banUser({ ...record, explainBanKey: 'redCard.banReason' });
  assert.equal(f.kicks[0][1], 'Kırmızı kart · 15 dakika boyunca odaya giremezsin.');
  f.system.finalize();
});

test("ban is persisted, added to native banList, enforced by UID and removed after 30 minutes", async () => {
  const f = fixture();
  await f.system.banUser(record);
  assert.equal(f.native.size, 1);
  assert.equal(f.saved.length, 1);
  assert.equal(f.kicks[0][2], false); // addAuthBan owns the timed entry, not kickPlayer.
  assert.equal((await f.system.getActiveBan({ auth: "new-auth", uid: "u7" })).banTime, record.banTime);
  const timer = [...f.timers][0];
  assert.equal(timer.delay, 30 * 60_000);
  f.setTime(record.banTime);
  timer.callback();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.native.size, 0);
  assert.equal(f.cleared.length, 1);
  assert.equal(await f.system.getActiveBan({ auth: "auth-7" }), null);
  f.system.finalize();
});

test("room restart restores active bans without restoring already expired bans", async () => {
  const expired = { ...record, auth: "old-auth", banTime: 999_999 };
  const f = fixture([record, expired]);
  await f.system.ready();
  await f.system.flush();
  assert.equal(f.native.size, 1);
  assert.equal([...f.native.values()][0], "auth-7");
  assert.equal(f.cleared[0].auth, "old-auth");
  assert.equal([...f.timers][0].delay, record.banTime - 1_000_000);
  f.system.finalize();
});

test("failed Firebase persistence retains the local ban and kicks the target", async () => {
  const f = fixture();
  f.repository.saveTimedBan = async () => { throw new Error("offline"); };
  const result = await f.system.banUser(record);
  assert.equal(result.success, true);
  assert.equal(result.persisted, false);
  assert.equal(f.native.size, 1);
  assert.ok(f.kicks.length > 0);
  assert.equal((await f.system.getActiveBan({ uid: 'u7' })).banTime, record.banTime);
  f.system.finalize();
});

test("stale expiry callbacks cannot erase a longer replacement ban", async () => {
  const f = fixture();
  await f.system.banUser({ ...record, banTime: 1_001_000 });
  const oldTimer = [...f.timers][0];
  await f.system.banUser({ ...record, banTime: 1_002_000 });
  f.setTime(1_001_000);
  oldTimer.callback();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.native.size, 1);
  assert.equal(f.cleared.length, 0);
  assert.equal((await f.system.getActiveBan({ auth: "auth-7" })).banTime, 1_002_000);
  f.system.finalize();
});

test("joining a banned account using another auth never creates an authenticated session", async () => {
  const kicks = [];
  const player = { id: 7, name: "Demo", auth: "new-auth", conn: "test-conn", flag: "tr", team: { id: 0 } };
  const room = { getPlayer: () => player, sendAnnouncement() {}, kickPlayer: (...args) => kicks.push(args) };
  const system = createPlayerAccessSystem({ getRoom: () => room, OperationType: { SendChat: 4 },
    accountRepository: { async tryAutoLogin() { return { status: "authenticated", account: { uid: "u7", displayName: "Demo" } }; } },
    getActiveBan: async ({ uid }) => uid === "u7" ? { banTime: Date.now() + 30 * 60_000 } : null });
  system.handlePlayerJoin(player);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(kicks.length, 1);
  assert.equal(kicks[0][2], false);
  assert.equal(system.sessions.get(7).login, false);
  system.finalize();
});
