const test = require('node:test');
const assert = require('node:assert/strict');
const FootballRoomConfig = require('../../src/room/football-room.config');
function RoomConfig() {}
const API = { RoomConfig, AllowFlags: { CreateRoom: 1, JoinRoom: 2 },
  OperationType: { SendInput: 1, SendChat: 2 } };

test('room red-card exit survives match reset and pause without permitting more input or charged kicks', t => {
  const calls = [], timers = new Map();
  let serial = 0;
  const players = [1, 2].map(id => ({ id, name: `P${id}`, auth: `auth-${id}`, team: { id },
    disc: { radius: 15, pos: { x: id * 20, y: 0 }, speed: { x: 1, y: 0 }, invMass: 0.5 } }));
  const config = new FootballRoomConfig(API, { enablePlayerAccess: false,
    refereeScheduleTimeout(callback) { timers.set(++serial, callback); return serial; },
    refereeCancelTimeout(id) { timers.delete(id); } });
  config.room = { players, gameState: { state: 1 },
    getPlayer: id => players.find(p => p.id === id),
    getBall: () => ({ pos: { x: 10, y: 0 }, speed: { x: 0, y: 0 }, radius: 8 }),
    setPlayerDiscProperties(id, values) {
      calls.push(['disc', id, values]);
      if (Number.isFinite(values.x)) this.getPlayer(id).disc.pos = { x: values.x, y: values.y };
    },
    fakeSendPlayerInput: (...args) => calls.push(['input', ...args]),
    sendAnnouncement() {}, setPlayerAvatar() {},
    kickPlayer: (...args) => calls.push(['kick', ...args]) };
  config.currentMapType = 'match';
  t.after(() => config.finalize());
  config.refereeSystem.handleFoul({ offenderId: 2, offenderName: 'P2', offenderTeamId: 2,
    victimId: 1, victimTeamId: 1, position: { x: 0, y: 0 }, decision: { sanction: 'red' } });
  assert.deepEqual(players[1].disc.pos, { x: 700, y: 975 });
  assert.deepEqual(calls.find(c => c[0] === 'input'), ['input', 0, 2]);
  assert.equal(calls.filter(c => c[0] === 'kick').length, 0);
  const message = { byId: 2, input: 31 };
  config.onOperationReceived(API.OperationType.SendInput, message);
  assert.equal(message.input, 0);
  let kicks = 0;
  config.ballCurveSystem.handlePlayerBallKick = () => { kicks++; };
  config.onPlayerBallKick(2);
  assert.equal(kicks, 0);
  config.refereeSystem.resetAll();
  config.onGamePauseChange(true);
  for (const [id, callback] of [...timers]) { timers.delete(id); callback(); }
  assert.equal(calls.filter(c => c[0] === 'kick').length, 1);
  assert.equal(calls.find(c => c[0] === 'kick')[1], 2);
});

test('match end expels a pending red card before shootout selection, even before native leave arrives', async t => {
  const calls = [], timers = new Map(), persisted = [];
  let sequence = 0;
  const players = [1, 2, 3, 4].map(id => ({ id, name: `P${id}`, auth: `auth-${id}`,
    team: { id: id <= 2 ? 1 : 2 },
    disc: { radius: 15, pos: { x: 20 * id, y: 0 }, speed: { x: 0, y: 0 }, invMass: 0.5 } }));
  const config = new FootballRoomConfig(API, {
    enableMatchResults: false, enableCommands: false, enableBanReports: false,
    accountRepository: {
      async listTimedBans() { return []; }, async saveTimedBan(record) { persisted.push(record); },
      async clearTimedBan() {},
    },
    refereeScheduleTimeout(callback) { timers.set(++sequence, callback); return sequence; },
    refereeCancelTimeout(id) { timers.delete(id); },
    shootoutScheduleTimeout(callback) { return { callback, unref() {} }; }, shootoutCancelTimeout() {},
  });
  t.after(() => config.finalize());
  config.room = { players, gameState: { state: 1 }, getPlayer: id => players.find(p => p.id === id),
    getBall: () => ({ pos: { x: 10, y: 0 }, speed: { x: 0, y: 0 }, radius: 8 }),
    setPlayerDiscProperties(id, values) { calls.push(['disc', id]);
      if (Number.isFinite(values.x)) this.getPlayer(id).disc.pos = { x: values.x, y: values.y }; },
    sendAnnouncement() {}, setPlayerAvatar() {}, fakeSendPlayerInput() {}, stopGame() {},
    addAuthBan() { return [1]; }, removeBan() {},
    kickPlayer: (...args) => calls.push(['kick', ...args]), // Leave callback intentionally delayed.
  };
  for (const player of players) {
    config.playerSessions.create(player, { displayName: player.name, nameKey: player.name }, 20000);
    config.playerSessions.authenticate(player.id, { uid: `uid-${player.id}`, language: 'tr', displayName: player.name });
  }
  config.currentMapType = 'match';
  const flow = config.matchFlowSystem;
  flow.state.phase = flow.PHASE.MATCH;
  flow.state.lockedMatchTeams = new Map([[1, 1], [2, 1], [3, 2], [4, 2]]);
  flow.state.lineup = { assignments: players.map(p => ({ playerId: p.id, teamId: p.team.id,
    role: p.id % 2 ? 'forward' : 'goalkeeper' })) };
  config.onGameStart();
  config.refereeSystem.handleFoul({ offenderId: 1, offenderName: 'P1', offenderTeamId: 1,
    victimId: 3, victimTeamId: 2, position: { x: 0, y: 0 }, decision: { sanction: 'red' } });
  assert.equal(calls.filter(c => c[0] === 'kick').length, 0);
  config.onGameEnd(0);
  assert.equal(calls.filter(c => c[0] === 'kick').length, 1);
  assert.equal(config.shootoutSystem.isActive(), true);
  assert.deepEqual(config.shootoutSystem.state.orders.red.map(p => p.playerId), [2]);
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(persisted.some(record => record.auth === 'auth-1'));
});
