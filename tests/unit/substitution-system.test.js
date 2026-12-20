const test = require('node:test');
const assert = require('node:assert/strict');
const { createSubstitutionSystem, configureSubstitutionStadium } = require('../../src/football/players/substitution.system');
const defaults = require('../../config/rules/substitution.config');

function fixture({ getAssignment } = {}) {
  const players = [1, 2].map(id => ({ id, team: id,
    disc: { pos: { x: 0, y: 0 }, cGroup: id === 1 ? 2 : 4 } }));
  let vacancies = [1];
  let candidates = true;
  const pauses = [];
  const announcements = [];
  const events = [];
  const room = { players, gameState: { pauseGameTickCounter: 0 },
    getPlayer: id => players.find(p => p.id === id),
    sendAnnouncement(message, id, color, style, sound) {
      announcements.push({ message, id, color, style, sound }); events.push('announce');
    },
    setGamePaused(value) { pauses.push(value); events.push('pause'); system.handleGamePauseChange(value); },
    setPlayerDiscProperties(id, props) { const p = this.getPlayer(id); if (!p) return;
      if ('x' in props) p.disc.pos.x = props.x; if ('y' in props) p.disc.pos.y = props.y;
      if ('cGroup' in props) p.disc.cGroup = props.cGroup;
    } };
  const system = createSubstitutionSystem({ getRoom: () => room, getCurrentMapType: () => 'match',
    getAssignment,
    getVacancies: () => vacancies, hasCandidates: () => candidates,
    getLanguage: id => id === 2 ? 'en' : 'tr', promptCaptains: () => events.push('prompt') });
  return { system, players, pauses, announcements, events, room, setVacancies: value => { vacancies = value; },
    setCandidates(value) { candidates = value; } };
}

test('substitution notice follows the pause, precedes recruitment and is not repeated while paused', () => {
  const f = fixture();
  f.system.handleStoppage();
  assert.deepEqual(f.events, ['pause', 'announce', 'announce', 'prompt']);
  assert.deepEqual(f.announcements, [
    { message: '🔄 Oyuncu değişikliği yapılıyor…', id: 1, color: 0xd7d7d7, style: 'normal', sound: 0 },
    { message: '🔄 Substitutions in progress…', id: 2, color: 0xd7d7d7, style: 'normal', sound: 0 },
  ]);
  f.system.handleStoppage();
  assert.equal(f.announcements.length, 2);
});

test('entry permission includes the current assigned position only for that player', () => {
  let assignment = { slotKey: 'mc', role: 'midfielder' };
  const f = fixture({ getAssignment: () => assignment }); f.setVacancies([]);
  f.system.handleSelected({ playerId: 1, teamId: 1 });
  assert.equal(f.announcements.length, 1);
  assert.ok(f.announcements[0].message.startsWith('⏳'));
  assignment = { slotKey: 'ml', role: 'midfielder' };
  f.system.handleStoppage();
  assert.deepEqual(f.announcements.at(-1), {
    message: '✔ Mevkin: Sol kanat · Sahaya girebilirsin, mevkine sadık kal.',
    id: 1, color: 0xd7d7d7, style: 'normal', sound: 1,
  });
  f.system.handleStoppage();
  assert.equal(f.announcements.length, 2, 'permission is sent once');
});

for (const [slotKey, role, label] of [
  ['gk', 'goalkeeper', 'goalkeeper'], ['dl', 'defender', 'defender'],
  ['dr', 'defender', 'defender'], ['mc', 'midfielder', 'midfielder'],
  ['ml', 'midfielder', 'left winger'], ['mr', 'midfielder', 'right winger'],
  ['st', 'forward', 'forward'],
]) test(`immediate entry names the assigned ${slotKey} position in the player's language`, () => {
  const f = fixture({ getAssignment: id => id === 2 ? { slotKey, role } : null });
  f.system.handleSelected({ playerId: 2, teamId: 2, immediate: true });
  assert.deepEqual(f.announcements.map(a => [a.id, a.message]), [
    [2, `✔ Your position: ${label} · You may enter the pitch, stay in your position.`],
  ]);
});

test('no eligible substitutes means no pause; losing the last candidate releases an owned pause', () => {
  const f = fixture();
  f.setCandidates(false); f.system.handleStoppage();
  assert.deepEqual(f.pauses, []);
  f.setCandidates(true); f.system.handleStoppage();
  assert.deepEqual(f.pauses, [true]);
  f.setCandidates(false); f.system.syncPlayers();
  assert.deepEqual(f.pauses, [true, false]);
  assert.equal(f.system.getState().ownedPause, false);
  f.system.handleGamePauseChange(true); f.system.syncPlayers();
  assert.deepEqual(f.pauses, [true, false]); // Never unpause an admin's pause.
});

test('live selections wait at red/blue benches until a stoppage clears their collision bit', () => {
  const f = fixture(); f.setVacancies([]);
  for (const id of [1, 2]) f.system.handleSelected({ playerId: id, teamId: id });
  f.system.syncPlayers();
  assert.deepEqual(f.players.map(p => p.disc.pos), [{ x: -700, y: 975 }, { x: 700, y: 975 }]);
  for (const p of f.players) assert.ok(p.disc.cGroup & defaults.benchFlag);
  f.system.handleStoppage();
  assert.equal(f.system.isWaiting(1), false);
  assert.deepEqual(f.players.map(p => p.disc.cGroup), [2, 4]);
  assert.equal(f.pauses.length, 0);
  assert.deepEqual(f.announcements.filter(a => a.message.startsWith('✔')).map(a => [a.id, a.message]), [
    [1, '✔ Sahaya girebilirsin · mevkine sadık kal.'],
    [2, '✔ You may enter the pitch · stay in your position.'],
  ]);
  f.system.handleStoppage();
  assert.equal(f.announcements.filter(a => a.message.startsWith('✔')).length, 2);
});

test('vacancy pauses at stoppage, paused selection enters immediately and auto-resumes only its own pause', () => {
  const f = fixture();
  f.system.handleStoppage();
  assert.deepEqual(f.pauses, [true]);
  f.system.handleSelected({ playerId: 1, teamId: 1 });
  assert.equal(f.system.isWaiting(1), false);
  assert.equal(f.announcements.at(-1).message, '✔ Sahaya girebilirsin · mevkine sadık kal.');
  f.setVacancies([]); f.system.syncPlayers();
  assert.deepEqual(f.pauses, [true, false]);
  f.system.handleGamePauseChange(true);
  f.system.handleSelected({ playerId: 2, teamId: 2 }); f.system.syncPlayers();
  assert.equal(f.system.isWaiting(2), false);
  assert.deepEqual(f.pauses, [true, false]);
});

test('multiple vacancies keep bot pause until all slots are filled', () => {
  const f = fixture(); f.setVacancies([1, 2]); f.system.handleStoppage();
  f.setVacancies([2]); f.system.syncPlayers(); assert.deepEqual(f.pauses, [true]);
  f.setVacancies([]); f.system.syncPlayers(); assert.deepEqual(f.pauses, [true, false]);
});

test('reconnecting during an existing stoppage may enter without creating a new bench wait', () => {
  const f = fixture(); f.setVacancies([]);
  f.system.handleSelected({ playerId: 1, teamId: 1, immediate: true });
  f.system.syncPlayers();
  assert.equal(f.system.isWaiting(1), false);
  assert.deepEqual(f.players[0].disc.pos, defaults.positions[1]);
  assert.equal(f.announcements.at(-1).message, '✔ Sahaya girebilirsin · mevkine sadık kal.');
});

test('bench flag cleanup preserves other restart flags and removes stale restores', () => {
  const f = fixture(); f.setVacancies([]);
  f.system.handleSelected({ playerId: 1, teamId: 1 }); f.system.syncPlayers();
  f.players[0].disc.cGroup |= 33554432;
  f.system.handleStoppage();
  assert.equal(f.players[0].disc.cGroup, 2 | 33554432);
  f.players[0].disc.cGroup |= defaults.benchFlag;
  f.system.syncPlayers();
  assert.equal(f.players[0].disc.cGroup, 2 | 33554432);
});

test('only bench players collide with every ffff01 segment', () => {
  const stadium = { segments: [{ color: 0xffff01, cMask: 63, cGroup: 32 },
    { color: 'ffff01', cMask: 268435456, cGroup: 32 }, { color: 0x111111, cMask: 63 }] };
  configureSubstitutionStadium(stadium);
  for (const s of stadium.segments.slice(0, 2)) assert.equal(s.cMask, defaults.benchFlag);
  assert.equal(stadium.segments[2].cMask, 63);
});

test('a stoppage before native team creation preserves the bench spawn but cancels its lock', () => {
  const f = fixture(); f.setVacancies([]);
  const incoming = f.players[0]; incoming.team = 0; incoming.disc = null;
  f.system.handleSelected({ playerId: 1, teamId: 1 });
  f.system.handleStoppage();
  assert.equal(f.system.isWaiting(1), false);
  incoming.team = 1; incoming.disc = { pos: { x: 0, y: 0 }, cGroup: 2 };
  f.system.syncPlayers();
  assert.deepEqual(incoming.disc.pos, defaults.positions[1]);
  assert.equal(incoming.disc.cGroup, 2);
  incoming.disc.pos.y = 700; f.system.syncPlayers();
  assert.equal(incoming.disc.pos.y, 700, 'unlocked entry is only placed once');
});

for (const cancel of ['team', 'leave', 'reset']) test(`${cancel} clears an unplaced bench entry`, () => {
  const f = fixture(); f.setVacancies([]);
  f.system.handleSelected({ playerId: 1, teamId: 1 });
  if (cancel === 'team') f.system.handlePlayerTeamChange(1, 0);
  else if (cancel === 'leave') f.system.handlePlayerLeave(1);
  else f.system.resetAll();
  f.players[0].disc.pos = { x: 100, y: 50 };
  f.system.syncPlayers();
  assert.equal(f.system.isWaiting(1), false);
  assert.deepEqual(f.players[0].disc.pos, { x: 100, y: 50 });
});
