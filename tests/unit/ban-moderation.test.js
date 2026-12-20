const test = require('node:test');
const assert = require('node:assert/strict');
const { createCommandSystem } = require('../../src/commands/command-system');
const { ADMIN_AUTHS } = require('../../config/room/admins.config');
const settle = () => new Promise(resolve => setImmediate(resolve));
function fixture() {
  const player = { id: 1, name: 'Admin', auth: ADMIN_AUTHS[0], isAdmin: true, team: 1 };
  const session = { uid: 'admin', login: true, language: 'tr', mutedUntil: Date.now() + 60_000 };
  const sessions = new Map([[1, session]]), messages = [], removed = [];
  let clearCalls = 0, selectable = false;
  const room = { players: [player], getPlayer: id => id === 1 ? player : null,
    sendAnnouncement: (...args) => messages.push(args) };
  const timedBans = { async listActiveBans() { return { success: true, entries: [{ auth: 'secret-target-auth',
    uid: 'u2', name: 'Target', banTime: Date.now() + 60000, operationId: 'ban-1', explainBan: 'reason' }] }; },
    async unbanUser(...args) { removed.push(args); return { success: true, persisted: true }; },
    async clearAll() { clearCalls++; return { success: true, persisted: true }; } };
  const system = createCommandSystem({ getRoom: () => room, OperationType: { SendChat: 4 },
    sessions, timedBans, accountRepository: {}, commandCooldownMs: 0,
    getCurrentMapType: () => 'match', matchFlow: { canSelectPlayer: () => selectable } });
  return { system, timedBans, messages, session, player, removed, get clearCalls() { return clearCalls; },
    canSelect: value => { selectable = value; },
    async chat(text) { const result = system.handleOperationReceived(4, { byId: 1, text }); await settle(); return result; } };
}
test('ban list and numbered unban follow the legacy flow without exposing auth IDs', async t => {
  const f = fixture(); t.after(() => f.system.finalize());
  await f.chat('!bankaldır 1'); assert.match(f.messages.at(-1)[0], /Önce !banlistesi/u);
  await f.chat('!banlistesi');
  assert.match(f.messages.at(-1)[0], /Target/u);
  assert.ok(!f.messages.at(-1)[0].includes('secret-target-auth'));
  const selection = f.session.banSelection.entries[0];
  await f.chat('!bankaldır 1');
  assert.deepEqual(f.removed[0], [selection.auth, selection.banTime, 'ban-1']);
  assert.equal(f.session.banSelection, undefined);
});
test('clearbans calls the unified backend service and uses its pending-cleanup warning', async t => {
  const f = fixture(); t.after(() => f.system.finalize());
  await f.chat('!bantemizle'); assert.equal(f.clearCalls, 1);
  assert.match(f.messages.at(-1)[0], /Ban listesi temizlendi/u);
  f.timedBans.clearAll = async () => ({ success: true, persisted: false });
  await f.chat('!clearbans'); assert.match(f.messages.at(-1)[0], /Supabase temizliği/u);
});
test('muted users can use team chat and valid roster IDs but not public chat', async t => {
  const f = fixture(); t.after(() => f.system.finalize()); f.player.isAdmin = false;
  f.system.state.globalMute = true;
  await f.chat('!t hello'); assert.ok(f.messages.some(([message]) => message.includes('hello')));
  assert.equal(await f.chat('public message'), false);
  f.canSelect(true); assert.equal(await f.chat('23'), true);
  f.canSelect(false); assert.equal(await f.chat('23'), false);
});
test('ban list and unban remain admin-only', async t => {
  const f = fixture(); t.after(() => f.system.finalize()); f.player.isAdmin = false;
  await f.chat('!banlist'); assert.equal(f.session.banSelection, undefined);
  await f.chat('!unban 1'); assert.equal(f.removed.length, 0);
});
