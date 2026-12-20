const test = require('node:test');
const assert = require('node:assert/strict');
const { createDefaultCommandRegistry } = require('../../src/commands/registry');
const { buildStatLeaderboard } = require('../../src/services/supabase/stat-leaderboard');
const definitions = require('../../config/stat-leaderboards.config');
const { HELP_CATEGORIES } = require('../../config/help-menu.config');
const { createCommandSystem } = require('../../src/commands');

test('obsolete rank leaderboard commands are removed while SP remains available', () => {
  const registry = createDefaultCommandRegistry();
  for (const alias of ['toprank', 'top', 'siralamalar', 'sıralama', 'toprutbe', 'toprütbe']) {
    assert.equal(registry.find(alias), null);
  }
  assert.equal(registry.find('sp'), registry.find('seasonpoints'));
  assert.ok(registry.find('rank'));
  assert.equal(registry.find('stats'), registry.find('rank'));
});

function fixture(language = 'tr', uid = 'u8') {
  const announcements = [], requests = [];
  const player = { id: 8, name: 'Demo' };
  const session = { uid, name: 'Demo', login: true, language, stats: {} };
  const sessions = new Map([[8, session]]);
  const room = { getPlayer: id => id === 8 ? player : null,
    sendAnnouncement: (...args) => announcements.push(args) };
  const data = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`p${i + 1}`, {
    uid: `u${i + 1}`, displayName: i === 7 ? 'Demo' : `Player${i + 1}`,
    stats: Object.fromEntries(definitions.map(definition => [definition.stat, 80 - i * 10])),
  }]));
  const repository = { async getStatLeaderboard(metric, options) {
    requests.push({ metric, options }); return buildStatLeaderboard(data, metric, options);
  } };
  return { announcements, requests, sessions, repository, data,
    context: { room, player, session, sessions, args: [], accountRepository: repository } };
}

test('all seven leaderboard command pairs show five values and the caller outside the top five, privately in blue', async () => {
  const registry = createDefaultCommandRegistry();
  for (const definition of definitions) for (const language of ['tr', 'en']) {
    const f = fixture(language);
    const command = registry.find(language === 'tr' ? definition.aliases[0] || definition.name : definition.name);
    assert.equal(command.name, definition.name);
    await command.execute(f.context);
    assert.equal(f.requests[0].metric, definition.stat);
    assert.deepEqual(f.requests[0].options, { uid: 'u8', limit: 5 });
    const [message, target, color] = f.announcements[0];
    assert.equal(target, 8);
    assert.equal(color, 0x3498db);
    for (let i = 1; i <= 5; i++) assert.ok(message.includes(`${i}. Player${i} · ${90 - i * 10}`));
    assert.ok(!message.includes('Player6'));
    assert.ok(message.includes('8. Demo · 10'));
    assert.ok(message.includes(language === 'en' ? 'Your rank ›' : 'Sıran ›'));
  }
});

test('a player in the first five is not repeated at the bottom and help entries are all ready', async () => {
  const registry = createDefaultCommandRegistry();
  const f = fixture('en', 'u1');
  await registry.find('goal').execute(f.context);
  assert.ok(!f.announcements[0][0].includes('Your rank ›'));
  for (const entry of HELP_CATEGORIES.find(category => category.id === 2).commands) {
    assert.notEqual(entry.ready, false);
    assert.ok(registry.find(entry.name));
  }
});

test('empty data and missing caller rank have a localized response, not a fabricated place', async () => {
  const f = fixture('en');
  f.context.accountRepository = { async getStatLeaderboard() { return { entries: [], self: null }; } };
  await createDefaultCommandRegistry().find('assist').execute(f.context);
  assert.match(f.announcements[0][0], /No stats recorded/);
  assert.match(f.announcements[0][0], /not ranked yet · 0 assists/);
});

test('disconnecting or changing login while a request is pending cannot deliver its response to another session', async () => {
  const f = fixture();
  f.context.accountRepository = { async getStatLeaderboard() {
    f.sessions.set(8, { ...f.context.session, uid: 'new-user' });
    return { entries: [], self: null };
  } };
  await createDefaultCommandRegistry().find('sp').execute(f.context);
  assert.equal(f.announcements.length, 0);
});

test('extra arguments show usage without requesting Firebase', async () => {
  const f = fixture(); f.context.args = ['123'];
  await createDefaultCommandRegistry().find('gol').execute(f.context);
  assert.equal(f.requests.length, 0);
  assert.match(f.announcements[0][0], /!gol/);
});

test('chat dispatch handles leaderboard aliases and does not broadcast the command text', async t => {
  const f = fixture();
  const system = createCommandSystem({ getRoom: () => f.context.room, sessions: f.sessions,
    OperationType: { SendChat: 4 }, accountRepository: f.repository, commandCooldownMs: 0 });
  t.after(() => system.finalize());
  assert.equal(system.handleOperationReceived(4, { byId: 8, text: '!tç' }), false);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.requests[0].metric, 'tackles');
  assert.equal(f.announcements.length, 1);
});
