const test = require('node:test');
const assert = require('node:assert/strict');
const settings = { OWNER_AUTH: 'owner-role', MANAGEMENT_AUTHS: 'management-role',
  SENIOR_ADMIN_AUTHS: 'senior-role', ADMIN_AUTHS: 'regular-role' };
const previous = Object.fromEntries(Object.keys(settings).map(key => [key, process.env[key]]));
Object.assign(process.env, settings);
const { createCommandSystem } = require('../../src/commands/command-system');
for (const [key, value] of Object.entries(previous)) {
  if (value === undefined) delete process.env[key]; else process.env[key] = value;
}

const commands = [
  ['!kick 2', 'kick', ['owner', 'management', 'senior', 'regular', 'temporary']],
  ['!at 2', 'kick', ['owner', 'management', 'senior', 'regular', 'temporary']],
  ['!ban 2', 'ban', ['owner', 'management', 'senior', 'regular', 'temporary']],
  ['!yasakla 2', 'ban', ['owner', 'management', 'senior', 'regular', 'temporary']],
  ['!unban 1', 'unban', ['owner', 'management', 'senior', 'regular']],
  ['!bankaldır 1', 'unban', ['owner', 'management', 'senior', 'regular']],
  ['!clearbans', 'clear', ['owner', 'management', 'senior', 'regular']],
  ['!bantemizle', 'clear', ['owner', 'management', 'senior', 'regular']],
  ['!otobot', 'slots', ['owner', 'management', 'senior']],
  ['!closebot', 'close', ['owner', 'management']],
  ['!openbot', 'open', ['owner', 'management']],
];

for (const role of ['owner', 'management', 'senior', 'regular', 'temporary', 'ordinary']) {
  for (const [text, action, allowed] of commands) {
    test(`${role}: ${text} ${allowed.includes(role) ? 'executes' : 'is denied'}`, async t => {
      const actions = [], messages = [];
      const player = { id: 1, name: 'Actor', auth: `${role}-role`, isAdmin: role !== 'ordinary' };
      const target = { id: 2, name: 'Target', auth: 'target-auth', isAdmin: false };
      const session = { login: true, language: 'tr', banSelection: { expiresAt: Date.now() + 60000,
        entries: [{ auth: target.auth, banTime: Date.now() + 60000, operationId: 'one', name: 'Target' }] } };
      const sessions = new Map([[1, session], [2, { login: true }]]);
      const room = { players: [player, target], getPlayer: id => id === 1 ? player : id === 2 ? target : null,
        sendAnnouncement: (...args) => messages.push(args), kickPlayer: () => actions.push('kick') };
      const system = createCommandSystem({ getRoom: () => room, OperationType: { SendChat: 4 },
        sessions, accountRepository: {}, commandCooldownMs: 0,
        adminBans: { async banPlayer() { actions.push('ban'); } },
        timedBans: {
          async unbanUser() { actions.push('unban'); return { success: true }; },
          async clearAll() { actions.push('clear'); return { success: true }; },
        },
        roomCapacity: { toggleReservedSlots() { actions.push('slots'); return false; } },
        botControl: { async setEnabled(enabled) { actions.push(enabled ? 'open' : 'close'); return true; } },
      });
      t.after(() => system.finalize());
      assert.equal(system.handleOperationReceived(4, { byId: 1, text }), false);
      await new Promise(resolve => setImmediate(resolve));
      assert.deepEqual(actions, allowed.includes(role) ? [action] : []);
      assert.ok(messages.length > 0 || ['kick', 'ban'].includes(action));
    });
  }
}
