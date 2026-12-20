const assert = require("node:assert/strict");
const test = require("node:test");

const { createCommandSystem } = require("../../src/commands");
const { ADMIN_AUTHS } = require("../../config/room/admins.config");

const OperationType = { SendChat: 4 };

test('premium position commands remain private and silent even during command cooldown', () => {
  const calls = [];
  const f = createFixture({ commandCooldownMs: 60000,
    matchFlow: { changePremiumPosition: (...args) => { calls.push(args); return false; } } });
  f.session.lastCommandAt = Date.now();
  assert.equal(f.system.handleOperationReceived(OperationType.SendChat, { byId: 1, text: '!mevki 2' }), false);
  assert.equal(f.system.handleOperationReceived(OperationType.SendChat, { byId: 1, text: '!mevki 2' }), false);
  assert.equal(f.system.handleOperationReceived(OperationType.SendChat, { byId: 1, text: '!mevki' }), false);
  assert.deepEqual(calls, [[1, '2'], [1, '2']]);
  assert.equal(f.announcements.length, 0);
});

function createFixture({
  isAdmin = false,
  auth = "hax-auth",
  language = "tr",
  matchFlow,
  commandCooldownMs = 0,
  initialRoomPassword = null,
} = {}) {
  const announcements = [];
  const adminChanges = [];
  const kicks = [];
  const player = {
    id: 1,
    name: "Demo",
    auth,
    isAdmin,
  };
  const target = {
    id: 2,
    name: "Target",
    auth: "target-auth",
    isAdmin: false,
  };
  const session = {
    uid: "uid-demo",
    name: "Demo",
    login: true,
    language,
    primaryPosition: "CB",
    stats: { seasonPoints: 1106, rankPoints: 1106 },
    lastCommandAt: 0,
    mutedUntil: 0,
  };
  const targetSession = {
    uid: "uid-target",
    name: "Target",
    login: true,
    language: "tr",
    lastCommandAt: 0,
    mutedUntil: 0,
  };
  const sessionMap = new Map([
    [player.id, session],
    [target.id, targetSession],
  ]);
  const room = {
    players: [player, target],
    getPlayer(id) {
      return this.players.find((current) => current.id === id) ?? null;
    },
    sendAnnouncement(message, id, color, style) {
      announcements.push({ message, id, color, style });
    },
    kickPlayer(id, reason, ban) {
      kicks.push({ id, reason, ban });
    },
    setPlayerAdmin(id, value) {
      const current = this.getPlayer(id);
      if (current) current.isAdmin = value;
      adminChanges.push({ id, isAdmin: value });
    },
  };
  const system = createCommandSystem({
    getRoom: () => room,
    OperationType,
    sessions: { get: (id) => sessionMap.get(id) ?? null },
    accountRepository: {
      async getStatLeaderboard() { return { entries: [], self: null, totalPlayers: 0 }; },
      async setLanguagePreference({ language }) {
        return { success: true, language };
      },
    },
    matchFlow,
    commandCooldownMs,
    initialRoomPassword,
  });

  return {
    adminChanges,
    announcements,
    kicks,
    player,
    room,
    session,
    system,
    target,
  };
}

test('the private password query includes the initial .env room password and subsequent removal', () => {
  const f=createFixture({isAdmin:true,initialRoomPassword:'recipient-room-password'});
  f.system.handleOperationReceived(OperationType.SendChat,{byId:1,text:'!odasifregoster'});
  assert.ok(f.announcements.at(-1).message.includes('recipient-room-password'));
  assert.equal(f.announcements.at(-1).id,1);
  f.system.handleOperationReceived(OperationType.SendChat,{byId:1,text:'!odasifrekaldir'});
  assert.equal(f.system.state.roomPassword,null);
  f.system.handleOperationReceived(OperationType.SendChat,{byId:1,text:'!odasifregoster'});
  assert.ok(!f.announcements.at(-1).message.includes('recipient-room-password'));
});

for (const language of ['tr', 'en']) test(`${language} help categories open immediately without consuming the two-second command cooldown`, t => {
  const { DEFAULT_COMMAND_COOLDOWN_MS } = require('../../src/commands/command-system');
  assert.equal(DEFAULT_COMMAND_COOLDOWN_MS, 2000);
  let now = 10000;
  t.mock.method(Date, 'now', () => now);
  const f = createFixture({ language, commandCooldownMs: DEFAULT_COMMAND_COOLDOWN_MS });
  t.after(() => f.system.finalize());
  f.player.name = '[1] Demo';
  const chat = text => f.system.handleOperationReceived(4, { byId: 1, text });
  const error = language === 'tr'
    ? '✖ @Demo, komut bulunamadı · liste için !komutlar'
    : '✖ @Demo, unknown command · see the list with !help';
  chat('!komutlar');
  assert.equal(f.session.helpMenuActive, true);
  chat('1');
  assert.notEqual(f.announcements.at(-1).message, error);
  assert.equal(f.session.helpMenuActive, false, 'the category opens even in the same millisecond as !help');
  assert.equal(f.session.lastCommandAt, 10000, 'navigation must not consume command cooldown');
  now = 11999;
  chat('!help');
  assert.equal(f.announcements.at(-1).message, error);
  assert.equal(f.session.lastCommandAt, 10000);
  now = 12000;
  chat('!help');
  assert.equal(f.session.helpMenuActive, true);
  chat('6');
  assert.equal(f.session.helpMenuActive, false);
  assert.equal(f.session.lastCommandAt, 12000);
  assert.notEqual(f.announcements.at(-1).message, error);
  now = 13999;
  chat('!seri');
  assert.equal(f.announcements.at(-1).message, error);
  now = 14000;
  chat('!seri');
  assert.notEqual(f.announcements.at(-1).message, error);
  assert.ok(f.announcements.every(a => a.id === 1));
});

for (const language of ['tr', 'en']) test(`${language} invalid commands use the account name and streak commands show the team record`, async t => {
  let record = { count: 53, players: ['ester', 'Dassack', 'Sick'] };
  const matchFlow = { state: { winStreak: { teamId: 2, count: 5 } }, async getStreakRecord() { return record; } };
  const f = createFixture({ language, matchFlow });
  t.after(() => f.system.finalize());
  f.player.name = '[1] Demo';
  f.system.handleOperationReceived(4, { byId: 1, text: '!no-such-command' });
  assert.equal(f.announcements.at(-1).message, language === 'tr'
    ? '✖ @Demo, komut bulunamadı · liste için !komutlar'
    : '✖ @Demo, unknown command · see the list with !help');
  f.system.handleOperationReceived(4, { byId: 1, text: '!seri' });
  assert.equal(f.announcements.at(-1).message, language === 'tr'
    ? '🔥 🔵 Mavi takım · 5 maçlık galibiyet serisi' : '🔥 🔵 Blue team · 5-match winning streak');
  f.system.handleOperationReceived(4, { byId: 1, text: '!serirekoru' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.announcements.at(-1).message, language === 'tr'
    ? '🏆 Seri rekoru · 53 maç — ester, Dassack, Sick' : '🏆 Streak record · 53 matches — ester, Dassack, Sick');
  record = null; matchFlow.state.winStreak = { teamId: null, count: 0 };
  f.system.handleOperationReceived(4, { byId: 1, text: '!serirekoru' });
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(!f.announcements.at(-1).message.includes('53'));
  f.system.handleOperationReceived(4, { byId: 1, text: '!seri' });
  assert.equal(f.announcements.at(-1).message, language === 'tr'
    ? '▸ @Demo, şu an devam eden bir seri yok.'
    : '▸ @Demo, no winning streak is running right now.');
  assert.ok(f.announcements.every(a => a.id === 1));
});

for (const language of ['tr', 'en']) {
  test(`${language} AFK entry sends the blue limit privately then broadcasts status; exit broadcasts only`, async t => {
    const f = createFixture({ language });
    t.after(() => f.system.finalize());
    f.player.name = '[1] Demo';
    f.player.team = 0;
    f.session.joinedAt = Date.now() - 61_000;
    assert.equal(f.system.handleOperationReceived(OperationType.SendChat,
      { byId: 1, text: '!afk' }), false);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.session.afk, true);
    assert.deepEqual(f.announcements, [
      { message: language === 'tr'
        ? '✔ @Demo, AFK oldun · en fazla 10 dk kalabilirsin.'
        : '✔ @Demo, you\'re AFK · up to 10 min allowed.',
      id: 1, color: 0x3498db, style: 'normal' },
      { message: language === 'tr' ? '⏸ @Demo AFK\'ya geçti.' : '⏸ @Demo went AFK.',
        id: 1, color: 0xffffff, style: 'normal' },
      { message: '⏸ @Demo AFK\'ya geçti.', id: 2, color: 0xffffff, style: 'normal' },
    ]);
    // A rejected early exit must not announce a state change to the room.
    f.announcements.length = 0;
    f.system.handleOperationReceived(OperationType.SendChat, { byId: 1, text: '!afk' });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.session.afk, true);
    assert.equal(f.announcements.length, 1);
    assert.equal(f.announcements[0].id, 1);
    assert.equal(f.announcements[0].style, 'normal');
    assert.ok(!f.announcements[0].message.startsWith('▶️'));
    f.announcements.length = 0;
    f.session.afkSince = Date.now() - 61_000;
    f.system.handleOperationReceived(OperationType.SendChat, { byId: 1, text: '!afk' });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.session.afk, false);
    assert.deepEqual(f.announcements, [
      { message: language === 'tr' ? '▶ @Demo AFK\'dan döndü.' : '▶ @Demo is back from AFK.',
        id: 1, color: 0xffffff, style: 'normal' },
      { message: '▶ @Demo AFK\'dan döndü.', id: 2, color: 0xffffff, style: 'normal' },
    ]);
  });
}

for (const command of ['!afk', '!mevkim', '!t hello', '!oyuncular', '!mute 2', '!unmute 2']) {
  test(`${command} uses original nicknames without leaking or duplicating runtime IDs`, async () => {
    const f = createFixture({ isAdmin: true });
    f.player.name = '[1] Demo';
    f.target.name = '[2] Target';
    f.system.handleOperationReceived(OperationType.SendChat, { byId: 1, text: command });
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(f.announcements.length > 0);
    const text = f.announcements.map(entry => entry.message).join('\n');
    if (command === '!oyuncular') {
      assert.ok(text.includes('[1] Demo'));
      assert.ok(text.includes('[2] Target'));
      assert.ok(!text.includes('[1] [1]'));
      assert.ok(!text.includes('[2] [2]'));
    } else {
      assert.ok(!text.includes('[1] Demo'), text);
      assert.ok(!text.includes('[2] Target'), text);
    }
  });
}

for (const command of ['pm', 'msg', 'ozel', 'özel', 'pmblock', 'ozelsustur', 'özelsustur',
  'pmunblock', 'ozelac', 'özelaç']) {
  test(`removed private-message command !${command} cannot deliver a message`, () => {
    const f = createFixture();
    assert.equal(f.system.registry.find(command), null);
    f.system.handleOperationReceived(OperationType.SendChat, { byId: 1, text: `!${command} 2 hello` });
    assert.equal(f.announcements.length, 1);
    assert.equal(f.announcements[0].id, 1);
    assert.ok(!f.announcements[0].message.includes('hello'));
  });
}

for (const teamId of [0, 1, 2]) {
  test(`muted team ${teamId} player can use !t, visible only to the same team`, () => {
    const f = createFixture();
    f.player.team = { id: teamId };
    f.target.team = teamId;
    f.room.players.push(...[0, 1, 2].filter(id => id !== teamId)
      .map((id, index) => ({ id: index + 3, name: `Other${id}`, team: { id } })));
    f.session.mutedUntil = Date.now() + 60_000;
    f.system.handleOperationReceived(OperationType.SendChat, { byId: 1, text: 'public hello' });
    assert.equal(f.announcements.length, 1);
    assert.ok(!f.announcements[0].message.includes('public hello'));
    f.announcements.length = 0;
    f.system.handleOperationReceived(OperationType.SendChat, { byId: 1, text: '!t team hello' });
    assert.deepEqual(f.announcements.map(entry => entry.id), [1, 2]);
    assert.ok(f.announcements.every(entry => entry.message.includes('team hello')));
  });
}

test("!1 bosluk komutu listedeki auth icin adminligi acar ve kapatir", () => {
  const fixture = createFixture({ auth: ADMIN_AUTHS[0], isAdmin: true });

  fixture.system.handleOperationReceived(OperationType.SendChat, {
    byId: fixture.player.id,
    text: "!1",
  });
  assert.equal(fixture.adminChanges.length, 0);

  fixture.system.handleOperationReceived(OperationType.SendChat, {
    byId: fixture.player.id,
    text: "!1 ",
  });
  fixture.system.handleOperationReceived(OperationType.SendChat, {
    byId: fixture.player.id,
    text: "!1 ",
  });

  assert.deepEqual(fixture.adminChanges, [
    { id: fixture.player.id, isAdmin: false },
    { id: fixture.player.id, isAdmin: true },
  ]);
});

test("!1 bosluk komutunu listede olmayan auth kullanamaz", () => {
  const fixture = createFixture({ isAdmin: true });

  fixture.system.handleOperationReceived(OperationType.SendChat, {
    byId: fixture.player.id,
    text: "!1 ",
  });

  assert.equal(fixture.adminChanges.length, 0);
  assert.match(fixture.announcements.at(-1).message, /yalnizca|yalnızca/iu);
});

test("!rank komutunu sohbetten gizler ve rank kartını gönderir", () => {
  const fixture = createFixture();

  const allowed = fixture.system.handleOperationReceived(
    OperationType.SendChat,
    { byId: fixture.player.id, text: "!rank" },
  );

  assert.equal(allowed, false);
  assert.equal(fixture.announcements.length, 6);
  assert.match(fixture.announcements[1].message, /^👤 Demo  ·  /u);
});

test("normal oyuncu admin komutunu kullanamaz", () => {
  const fixture = createFixture();

  fixture.system.handleOperationReceived(OperationType.SendChat, {
    byId: fixture.player.id,
    text: "!kick 2",
  });

  assert.equal(fixture.kicks.length, 0);
  assert.match(fixture.announcements.at(-1).message, /yalnızca yöneticiler/u);
});

test("admin kick komutuyla hedef oyuncuyu atabilir", () => {
  const fixture = createFixture({ isAdmin: true });

  fixture.system.handleOperationReceived(OperationType.SendChat, {
    byId: fixture.player.id,
    text: "!kick 2 Test",
  });

  assert.deepEqual(fixture.kicks, [{ id: 2, reason: "Test", ban: false }]);
});



test("!en komutu oyuncunun dilini değiştirir", async () => {
  const fixture = createFixture();

  fixture.system.handleOperationReceived(OperationType.SendChat, {
    byId: fixture.player.id,
    text: "!en",
  });
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(fixture.session.language, "en");
  assert.match(fixture.announcements.at(-1).message, /English/u);
});

test("!help mavi cerceveli ve sutunlari hizali kategori menusu acar", () => {
  const fixture = createFixture();

  const allowed = fixture.system.handleOperationReceived(
    OperationType.SendChat,
    { byId: fixture.player.id, text: "!help" },
  );

  assert.equal(allowed, false);
  assert.equal(fixture.session.helpMenuActive, true);
  assert.equal(fixture.announcements.length, 1);
  assert.equal(fixture.announcements[0].color, 0x3498db);
  assert.match(fixture.announcements[0].message, /^─+\n📖 @/u);
  const lines = fixture.announcements[0].message.split('\n');
  assert.equal(lines.length, 6);
  assert.equal(lines[0], lines.at(-1));
  assert.match(lines[2], /\[1\] Hesap\s+\[4\] Maç/u);
  assert.match(lines[3], /\[2\] İstatistik\s+\[5\] Şikayet ve Oylama/u);
  assert.match(lines[4], /\[3\] Sohbet\s+\[6\] Discord ve Premium/u);
  assert.doesNotMatch(fixture.announcements[0].message, /market|eğlence/iu);
});

for (const language of ['tr', 'en']) for (const name of ['dc', 'premium']) {
  test(`${language} !${name} privately shows the community invite in normal blue text`, () => {
    const f = createFixture({ language });
    assert.equal(f.system.handleOperationReceived(OperationType.SendChat, { byId: 1, text: `!${name}` }), false);
    assert.equal(f.announcements.length, 1);
    const result = f.announcements[0];
    const settings = require('../../config/server.config').loadServerSettings();
    const expected = name === 'dc' ? '👾 Discord › '+settings.discordUrl
      : (language === 'tr' ? '🌟 Premium bilgisi › ' : '🌟 Premium info › ')+settings.vipInfoUrl;
    assert.deepEqual(result, { message: expected, id: 1, color: 0x3498db, style: 'normal' });
  });
}

for (const language of ['tr', 'en']) for (const category of [5, 6]) {
  test(`${language} help category ${category} renders its three-line reference panel even during captain picks`, t => {
    t.mock.method(Date, 'now', () => 10000);
    const f = createFixture({ language, commandCooldownMs: 2000, matchFlow: { canSelectPlayer: () => true } });
    f.system.handleOperationReceived(OperationType.SendChat, { byId: 1, text: '!help' });
    const handled = f.system.handleOperationReceived(OperationType.SendChat, { byId: 1, text: String(category) });
    assert.equal(handled, false, 'help selection must not leak into player drafting');
    const result = f.announcements.at(-1), lines = result.message.split('\n');
    assert.equal(result.id, 1);
    assert.equal(result.color, 0x3498db);
    assert.equal(result.style, 'normal');
    assert.equal(lines.length, 3);
    assert.ok(lines[0].startsWith('▸ '));
    assert.ok(/^\s+\S/u.test(lines[1]));
    assert.doesNotMatch(result.message, /─|Henüz hazır değil|Not ready yet/u);
    if (category === 5) {
      assert.match(result.message, /!admin \+/u);
      assert.match(result.message, /!v \+ ID/u);
      if (language === 'tr') assert.match(result.message, /!yetkili \+ SEBEP veya !admin \+ SEBEP/u);
    } else {
      assert.match(result.message, /!dc/u);
      assert.match(result.message, /!premium/u);
      assert.ok(f.system.registry.find('dc'));
      assert.ok(f.system.registry.find('premium'));
      assert.equal(f.system.registry.find('vip'), null);
    }
    assert.equal(f.session.helpMenuActive, false);
    assert.equal(f.system.handleOperationReceived(OperationType.SendChat, { byId: 1, text: '5' }), true,
      'normal drafting remains available once the help menu is closed');
  });
}

test("yardim menusu kategori numarasini sohbetten gizleyip komut aciklamalarini gosterir", () => {
  const fixture = createFixture();

  fixture.system.handleOperationReceived(OperationType.SendChat, {
    byId: fixture.player.id,
    text: "!help",
  });
  const allowed = fixture.system.handleOperationReceived(
    OperationType.SendChat,
    { byId: fixture.player.id, text: "1" },
  );

  assert.equal(allowed, false);
  assert.equal(fixture.session.helpMenuActive, false);
  assert.equal(fixture.announcements.length, 2);
  assert.match(fixture.announcements.at(-1).message, /▸ Hesap/u);
  assert.match(fixture.announcements.at(-1).message, /!kayıt \+ ŞİFRE/u);
  assert.match(fixture.announcements.at(-1).message, /!giriş \+ ŞİFRE/u);
  assert.match(fixture.announcements.at(-1).message, /!tr veya !en/u);
});

test("gecersiz yardim secimi menuyu kapatir", () => {
  const fixture = createFixture();

  fixture.system.handleOperationReceived(OperationType.SendChat, {
    byId: fixture.player.id,
    text: "!help",
  });
  fixture.system.handleOperationReceived(OperationType.SendChat, {
    byId: fixture.player.id,
    text: "9",
  });

  assert.equal(fixture.session.helpMenuActive, false);
  assert.match(fixture.announcements.at(-1).message, /Geçersiz seçim/u);
});

test("admin de oyunculara sunulan alti kategorili yardim menusunu gorur", () => {
  const fixture = createFixture({ isAdmin: true });

  fixture.system.handleOperationReceived(OperationType.SendChat, {
    byId: fixture.player.id,
    text: "!help",
  });
  assert.match(fixture.announcements.at(-1).message, /\[4\] Maç/u);

  fixture.system.handleOperationReceived(OperationType.SendChat, {
    byId: fixture.player.id,
    text: "4",
  });
  assert.match(fixture.announcements.at(-1).message, /!afk/u);
  assert.match(fixture.announcements.at(-1).message, /!mevkim/u);
  assert.doesNotMatch(fixture.announcements.at(-1).message, /!kick|!ban/u);
  assert.doesNotMatch(fixture.announcements.at(-1).message, /!1/u);
});

test("yardim menusu oyuncunun dilinde gosterilir", () => {
  const fixture = createFixture({ language: "en" });

  fixture.system.handleOperationReceived(OperationType.SendChat, {
    byId: fixture.player.id,
    text: "!help",
  });
  fixture.system.handleOperationReceived(OperationType.SendChat, {
    byId: fixture.player.id,
    text: "2",
  });

  assert.match(fixture.announcements.at(-1).message, /^▸ Stats/u);
  assert.match(fixture.announcements.at(-1).message, /!stats or !rank  —  your stats/u);
});

test("!t mesaji yalnizca ayni kirmizi takimdaki oyunculara gider", () => {
  const fixture = createFixture();
  fixture.player.team = { id: 1 };
  fixture.target.team = { id: 1 };
  fixture.room.players.push(
    { id: 3, name: "Blue", team: { id: 2 } },
    { id: 4, name: "Spec", team: { id: 0 } },
  );

  const allowed = fixture.system.handleOperationReceived(
    OperationType.SendChat,
    { byId: fixture.player.id, text: "!t merhaba" },
  );

  assert.equal(allowed, false);
  assert.deepEqual(
    fixture.announcements.map(({ id }) => id),
    [fixture.player.id, fixture.target.id],
  );
  assert.ok(
    fixture.announcements.every(({ message }) =>
      /^‹Takım› Demo: merhaba$/u.test(message),
    ),
  );
  assert.ok(fixture.announcements.every(entry => entry.color === 0xe56b5d && entry.style === 'normal'));
});

test("t mesaj bicimi mavi takim sohbeti olarak calisir", () => {
  const fixture = createFixture();
  fixture.player.team = { id: 2 };
  fixture.target.team = { id: 2 };
  fixture.room.players.push({ id: 3, name: "Red", team: { id: 1 } });

  const allowed = fixture.system.handleOperationReceived(
    OperationType.SendChat,
    { byId: fixture.player.id, text: "t savunmaya gel" },
  );

  assert.equal(allowed, false);
  assert.deepEqual(
    fixture.announcements.map(({ id }) => id),
    [fixture.player.id, fixture.target.id],
  );
  assert.match(
    fixture.announcements[0].message,
    /^‹Takım› Demo: savunmaya gel$/u,
  );
  assert.ok(fixture.announcements.every(entry => entry.color === 0x5b8def && entry.style === 'normal'));
});

test("spectator takim sohbeti yalnizca spectator oyunculara gider", () => {
  const fixture = createFixture();
  fixture.player.team = { id: 0 };
  fixture.target.team = { id: 0 };
  fixture.room.players.push({ id: 3, name: "Red", team: { id: 1 } });

  fixture.system.handleOperationReceived(OperationType.SendChat, {
    byId: fixture.player.id,
    text: "t spec mesaji",
  });

  assert.deepEqual(
    fixture.announcements.map(({ id }) => id),
    [fixture.player.id, fixture.target.id],
  );
  assert.match(fixture.announcements[0].message, /^‹Seyirci› Demo: spec mesaji$/u);
  assert.ok(fixture.announcements.every(entry => entry.color === 0xc1b9b9 && entry.style === 'normal'));
});

for (const side of [1, 2]) for (const command of ['t', '!t']) {
  test(`shootout team ${side}: ${command} includes its taker/keeper and bench, excludes opponents and spectators`, t => {
    const f = createFixture({ matchFlow: { state: { phase: 'shootout',
      lockedMatchTeams: new Map([[1, side], [2, side], [3, side], [4, 3 - side], [5, 3 - side]]) } } });
    t.after(() => f.system.finalize());
    f.player.team = { id: 0 };
    f.target.team = { id: side };
    f.room.players.push(
      { id: 3, name: 'OwnBench', team: { id: 0 } },
      { id: 4, name: 'OpposingBench', team: { id: 0 } },
      { id: 5, name: 'OpposingKeeper', team: { id: 3 - side } },
      { id: 6, name: 'Spectator', team: { id: 0 } },
    );
    assert.equal(f.system.handleOperationReceived(OperationType.SendChat,
      { byId: 1, text: `${command} private-team-message` }), false);
    assert.deepEqual(f.announcements.map(m => m.id), [1, 2, 3]);
    assert.ok(f.announcements.every(m => m.color === (side === 1 ? 0xe56b5d : 0x5b8def)));
    assert.ok(f.announcements.every(m => m.style === 'normal'));
    assert.match(f.announcements[0].message, /^‹Takım› Demo: private-team-message$/u);
  });
}

test('shootout spectator chat excludes both logical teams even while they are native spectators', t => {
  const f = createFixture({ matchFlow: { state: { phase: 'shootout',
    lockedMatchTeams: new Map([[2, 1], [3, 2]]) } } });
  t.after(() => f.system.finalize());
  f.player.team = f.target.team = { id: 0 };
  f.room.players.push({ id: 3, name: 'BlueBench', team: { id: 0 } },
    { id: 4, name: 'RealSpectator', team: { id: 0 } });
  f.system.handleOperationReceived(OperationType.SendChat, { byId: 1, text: '!t spectators-only' });
  assert.deepEqual(f.announcements.map(m => m.id), [1, 4]);
  assert.ok(f.announcements.every(m => m.color === 0xc1b9b9));
});

test('outside shootouts team chat still uses native teams even if a logical roster exists', t => {
  const f = createFixture({ matchFlow: { state: { phase: 'match',
    lockedMatchTeams: new Map([[1, 1], [2, 1], [3, 2]]) } } });
  t.after(() => f.system.finalize());
  f.player.team = { id: 0 }; f.target.team = { id: 1 };
  f.room.players.push({ id: 3, name: 'NativeSpectator', team: { id: 0 } });
  f.system.handleOperationReceived(OperationType.SendChat, { byId: 1, text: 't native-team-only' });
  assert.deepEqual(f.announcements.map(m => m.id), [1, 3]);
  assert.ok(f.announcements.every(m => m.color === 0xc1b9b9));
});

test("takim sohbeti yardim menusunun iletisim bolumunde listelenir", () => {
  const fixture = createFixture();

  fixture.system.handleOperationReceived(OperationType.SendChat, {
    byId: fixture.player.id,
    text: "!help",
  });
  fixture.system.handleOperationReceived(OperationType.SendChat, {
    byId: fixture.player.id,
    text: "3",
  });

  assert.match(
    fixture.announcements.at(-1).message,
    /!t \+ MESAJ veya t \+ MESAJ/u,
  );
});
