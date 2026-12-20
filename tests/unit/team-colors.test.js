const test = require('node:test');
const assert = require('node:assert/strict');
const settings = require('../../config/team-colors.json');
const { catalog, readableTextColor, createTeamColorCatalog, createTeamColorSystem } = require('../../src/room/players/team-colors.system');
const { createCommandSystem } = require('../../src/commands');

function fixture({ admin = true, language = 'tr', login = true } = {}) {
  const calls = [], messages = [];
  const player = { id: 1, name: 'Demo', auth: 'kit-test-auth', isAdmin: admin };
  const session = { uid: 'kit-user', login, language, lastCommandAt: 0, mutedUntil: 0 };
  const room = { players: [player, { id: 2, name: 'Other', isAdmin: false }],
    getPlayer: id => room.players.find(p => p.id === id),
    setTeamColors: (...args) => calls.push(args),
    sendAnnouncement: (text, id) => messages.push({ text, id }) };
  const colors = createTeamColorSystem({ getRoom: () => room });
  const commands = createCommandSystem({ getRoom: () => room, OperationType: { SendChat: 4 },
    sessions: { get: id => id === 1 ? session : null }, accountRepository: {}, teamColors: colors,
    commandCooldownMs: 0 });
  return { room, player, session, colors, calls, messages,
    chat: text => commands.handleOperationReceived(4, { byId: 1, text }) };
}

for (const [background, preferred, expected] of [
  [0xffff00, 0xffffff, 0x000000], [0xffffff, 0xffffff, 0x000000],
  [0xff8000, 0xffffff, 0x000000], [0xff0000, 0xffffff, 0x000000],
  [0x000080, 0x000000, 0xffffff], [0x000000, 0x000000, 0xffffff],
  [0x0000ff, 0xffffff, 0xffffff], [0xffffff, 0x172b50, 0x172b50],
]) test(`avatar lettering contrasts against #${background.toString(16).padStart(6, '0')}`, () => {
  assert.equal(readableTextColor([background], preferred), expected);
});

test('striped kits retain readable lettering and choose a stable centre-stripe fallback for black/white', () => {
  assert.equal(readableTextColor([0x000000, 0xffffff, 0x000000], 0xffffff), 0x000000);
  assert.equal(readableTextColor([0xffffff, 0x000000, 0xffffff], 0x000000), 0xffffff);
  assert.equal(readableTextColor([0x004d98, 0xa50044, 0x004d98], 0xffed02), 0xffed02);
  assert.equal(readableTextColor([], 0x123456), 0x123456);
});

test('a newer kit, room replacement or finalization cancels a queued lettering correction', () => {
  const queue = [], writes = [];
  let room = { setTeamColors: (...args) => writes.push(args) };
  const system = createTeamColorSystem({ getRoom: () => room, runAfterGameTick: fn => queue.push(fn) });
  const bad = { angleDeg: 0, text: 0xffffff, inner: [0xffff00] };
  system.handleTeamColorsChange(1, bad);
  system.apply(1, catalog.find('solid-blue'));
  queue.shift()();
  assert.deepEqual(writes, [[1, 0, 0xffffff, 0x0000ff]]);
  system.handleTeamColorsChange(1, bad);
  room = { setTeamColors: (...args) => writes.push(args) };
  queue.shift()(); assert.equal(writes.length, 1);
  system.handleTeamColorsChange(1, bad);
  system.finalize(); queue.shift()(); assert.equal(writes.length, 1);
});

test('editable catalogue has 20 clubs, 20 countries, all 18 current Super Lig clubs and matching team/ball colours', () => {
  assert.deepEqual(catalog.presets.reduce((counts, preset) => {
    counts[preset.group] = (counts[preset.group] ?? 0) + 1; return counts;
  }, {}), { original: 2, solid: 20, clubs: 20, countries: 20, superlig: 18 });
  assert.deepEqual(catalog.find('red-default').colors, [0xCC0033]);
  assert.deepEqual(catalog.find('blue-default').colors, [0x3333CC]);
  const ballColors = require('../../config/rules/throw-in.config').ballColors;
  assert.equal(ballColors.red, catalog.find('red-default').colors[0]);
  assert.equal(ballColors.blue, catalog.find('blue-default').colors[0]);
  assert.equal(catalog.find('İNGİLTERE').id, 'eng');
  assert.equal(catalog.find('Turkey').id, 'tur');
  assert.equal(catalog.find('Manchester United').id, 'manu');
  assert.equal(catalog.find('Çaykur Rizespor').id, 'rize');
  assert.equal(catalog.find('Bayern Münih').id, 'bayern');
  assert.equal(catalog.find('__proto__'), null);
  assert.ok(catalog.presets.every(preset => Object.isFrozen(preset) && Object.isFrozen(preset.colors)));
});

for (const invalid of ['hex', 'angle', 'stripes', 'duplicate', 'missing-id', 'original']) {
  test(`bad ${invalid} configuration is rejected before a native colour operation`, () => {
    const config = structuredClone(settings), entry = config.presets[2];
    if (invalid === 'hex') entry.colors = ['#12345G'];
    if (invalid === 'angle') entry.angle = 181;
    if (invalid === 'stripes') entry.colors.push('#FFFFFF', '#000000', '#000000');
    if (invalid === 'duplicate') entry.aliases.push('gs');
    if (invalid === 'missing-id') delete entry.id;
    if (invalid === 'original') config.presets.shift();
    assert.throws(() => createTeamColorCatalog(config), /invalid_team_colors_configuration/u);
  });
}

for (const [language, command] of [['tr', '!forma kırmızı GS'], ['en', '!kit red Galatasaray']]) {
  test(`${language}: an admin applies a preset with a localized private response, without redundant writes`, () => {
    const f = fixture({ language });
    assert.equal(f.chat(command), false);
    assert.deepEqual(f.calls, [[1, 0, 0x000000, 0xa90432, 0xfdb912]]);
    assert.ok(f.messages.at(-1).text.includes(language === 'tr' ? 'Kırmızı takımın forması' : "Red team's kit"));
    assert.equal(f.colors.get(1).id, 'gs');
    f.chat(command);
    assert.equal(f.calls.length, 1);
    assert.ok(f.messages.at(-1).text.includes(language === 'tr' ? 'zaten' : 'already'));
    assert.ok(f.messages.every(message => message.id === 1));
  });
}

test('blue original, two-team reset, full English names and Turkish aliases work', () => {
  const f = fixture();
  f.chat('!forma mavi Fenerbahçe'); f.chat('!kit red Manchester City');
  assert.equal(f.colors.get(1).id, 'city'); assert.equal(f.colors.get(2).id, 'fb');
  f.chat('!forma mavi orijinal');
  assert.deepEqual(f.calls.at(-1), [2, 0, 0xffffff, 0x3333CC]);
  f.chat('!kit reset');
  assert.equal(f.colors.get(1).id, 'red-default'); assert.equal(f.colors.get(2).id, 'blue-default');
  const count = f.calls.length; f.chat('!forma sıfırla');
  assert.equal(f.calls.length, count);
});

for (const [language, group, expected] of [['tr', 'kulüp', 'Kulüpler'], ['en', 'countries', 'Countries'], ['tr', 'Süper Lig', 'Süper Lig']]) {
  test(`${language}: catalogue group ${group} is private and paginated`, () => {
    const f = fixture({ language });
    // Group codes do not contain spaces; names of teams may contain spaces.
    f.chat(`${language === 'tr' ? '!forma liste' : '!kit list'} ${group.replace(' ', '')} 2`);
    const text = f.messages.at(-1).text;
    assert.ok(text.includes(expected)); assert.ok(text.includes('2/2'));
    assert.ok(text.split('\n').length <= 12);
    assert.equal(f.messages.at(-1).id, 1); assert.equal(f.calls.length, 0);
  });
}

test('catalogue pages, invalid requests and status never write colours', () => {
  const f = fixture({ language: 'en' });
  const pages = Math.ceil(catalog.presets.length / 10);
  f.chat(`!kit list ${pages}`); assert.ok(f.messages.at(-1).text.includes(`${pages}/${pages}`));
  f.chat(`!kit list all ${pages + 1}`); assert.ok(f.messages.at(-1).text.includes(`between 1 and ${pages}`));
  f.chat('!kit list clubs 0'); assert.ok(f.messages.at(-1).text.includes('!kit red|blue'));
  f.chat('!kit red no-such-team'); assert.ok(f.messages.at(-1).text.includes('Kit not found'));
  f.chat('!kit spectators gs'); f.chat('!kit reset extra'); f.chat('!kit');
  f.chat('!kit status'); assert.ok(f.messages.at(-1).text.includes('Original red'));
  assert.deepEqual(f.calls, []);
});

test('all solid colours accept Turkish and English names for either team with one native stripe', () => {
  const f = fixture();
  const solids = catalog.presets.filter(preset => preset.group === 'solid');
  assert.equal(solids.length, 20);
  for (const preset of solids) {
    for (const [team, language] of [[1, 'tr'], [2, 'en']]) {
      f.session.language = language;
      f.chat(`${team === 1 ? '!forma kırmızı' : '!kit blue'} ${preset.name[language]}`);
      assert.deepEqual(f.calls.at(-1), [team, 0, preset.textColor, ...preset.colors]);
      assert.equal(preset.colors.length, 1);
      assert.equal(f.colors.get(team).id, preset.id);
      const before = f.calls.length;
      f.chat(`!kit ${team} ${preset.id}`);
      assert.equal(f.calls.length, before);
    }
  }
  f.chat('!forma kırmızı düz kırmızı');
  assert.equal(f.colors.get(1).id, 'solid-red');
  assert.deepEqual(f.colors.get(1).colors, [0xff0000]);
  f.chat('!kit blue grey'); assert.equal(f.colors.get(2).id, 'solid-gray');
  f.chat('!forma kırmızı orijinal'); assert.equal(f.colors.get(1).id, 'red-default');
  f.chat('!forma liste düz 2'); assert.ok(f.messages.at(-1).text.includes('2/2'));
  f.chat('!kit list solid'); assert.ok(f.messages.at(-1).text.includes('Solid colours'));
  assert.ok(f.messages.every(message => message.id === 1));
});

for (const options of [{ admin: false }, { login: false }]) test(`unauthorized ${JSON.stringify(options)} cannot list or change kits`, () => {
  const f = fixture(options);
  for (const command of ['!forma kırmızı gs', '!kit blue fb', '!forma kırmızı siyah', '!kit blue white', '!kit reset', '!kit list']) f.chat(command);
  assert.deepEqual(f.calls, []);
  assert.ok(!f.messages.some(message => message.text.includes('gs · Galatasaray')));
});

test('native manual colour changes are reflected in status, and cannot invalidate write deduplication', async () => {
  const f = fixture({ language: 'en' });
  f.chat('!kit red gs');
  f.colors.handleTeamColorsChange(1, { angleDeg: 90, text: 123, inner: [456] });
  await Promise.resolve();
  assert.deepEqual(f.calls.at(-1), [1, 90, 0xffffff, 456]);
  f.chat('!kit status'); assert.ok(f.messages.at(-1).text.includes('Custom colours'));
  f.chat('!kit red gs'); assert.equal(f.calls.length, 3);
  f.colors.handleTeamColorsChange(1, { angleDeg: 0, text: 0x000000, inner: [0xa90432, 0xfdb912] });
  f.chat('!kit red gs'); assert.equal(f.calls.length, 3);
});

test('room replacement and a new system instance do not reuse another room selection', () => {
  let room = { setTeamColors() {} };
  const system = createTeamColorSystem({ getRoom: () => room }); system.initialize();
  system.apply(1, catalog.find('gs'));
  const calls = []; room = { setTeamColors: (...args) => calls.push(args) };
  assert.equal(system.get(1).id, 'red-default');
  system.apply(1, catalog.find('gs')); assert.equal(calls.length, 1);
  const fresh = createTeamColorSystem({ getRoom: () => room }); fresh.initialize();
  assert.equal(fresh.get(1).id, 'red-default'); assert.equal(fresh.get(2).id, 'blue-default');
  system.finalize(); fresh.finalize();
});
