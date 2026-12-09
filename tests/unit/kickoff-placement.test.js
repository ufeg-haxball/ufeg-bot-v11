const test = require('node:test');
const assert = require('node:assert/strict');
const { createMatchFlowSystem, PHASE } = require('../../src/phases/match-flow/match-flow.system');
const formation = require('../../config/formations/4-2-3-1');
const { getKickoffPosition } = require('../../src/football/players/formation-layout');

function fixture() {
  const queued = [], writes = [], excluded = new Set();
  const room = { stadium: {}, gameState: { state: 0 },
    players: [{ id: 1, team: 1 }, { id: 2, team: 2 }],
    getPlayer(id) { return this.players.find(p => p.id === id); },
    setPlayerDiscProperties: (id, props) => writes.push({ id, props }),
  };
  const system = createMatchFlowSystem({ getRoom: () => room,
    sessions: { get: () => ({ login: true, language: 'tr' }) },
    loadStadium: () => null, OperationType: {},
    getFormationSlots: team => formation.teams[team],
    isPlayerExcluded: id => excluded.has(id),
    runAfterGameTick: callback => queued.push(callback),
  });
  Object.assign(system.state, { phase: PHASE.MATCH, gameRunning: true,
    lineup: { assignments: room.players.map(p => ({ playerId: p.id, teamId: p.team,
      role: 'forward', slotKey: 'st', position: formation.teams[p.team].find(s => s.key === 'st').position })) } });
  return { system, room, writes, excluded, queued, flush() { for (const cb of queued.splice(0)) cb(); } };
}

test('kickoff positions are emitted after the native reset, once, in the selected formation', () => {
  const f = fixture();
  f.system.handlePositionsReset();
  assert.deepEqual(f.writes, [], 'no native operation may be emitted inside PositionsReset');
  f.flush();
  assert.equal(f.writes.length, 2);
  for (const [i, { id, props }] of f.writes.entries()) {
    const assignment = f.system.state.lineup.assignments[i];
    assert.equal(id, assignment.playerId);
    assert.deepEqual(props, { ...getKickoffPosition(assignment, formation.teams[assignment.teamId]),
      xspeed: 0, yspeed: 0, xgravity: 0, ygravity: 0 });
  }
  f.system.finalize();
});

for (const reason of ['live play', 'new game', 'new map', 'new lineup', 'shootout', 'stop', 'finalize']) {
  test(`queued kickoff placement is discarded after ${reason}`, () => {
    const f = fixture();
    f.system.handlePositionsReset();
    if (reason === 'live play') f.room.gameState.state = 1;
    else if (reason === 'new game') f.room.gameState = { state: 0 };
    else if (reason === 'new map') f.room.stadium = {};
    else if (reason === 'new lineup') f.system.state.lineup = { ...f.system.state.lineup };
    else if (reason === 'shootout') f.system.state.phase = PHASE.SHOOTOUT;
    else if (reason === 'stop') f.system.handleGameStop();
    else f.system.finalize();
    f.flush();
    assert.deepEqual(f.writes, []);
    f.system.finalize();
  });
}

test('duplicate reset callbacks coalesce and cannot place departed, moved or sent-off players', () => {
  for (const reason of ['departed', 'spectator', 'other team', 'sent off']) {
    const f = fixture();
    f.system.handlePositionsReset(); f.system.handlePositionsReset();
    if (reason === 'departed') f.room.players.shift();
    else if (reason === 'spectator') f.room.players[0].team = 0;
    else if (reason === 'other team') f.room.players[0].team = 2;
    else f.excluded.add(1);
    f.flush();
    assert.deepEqual(f.writes.map(w => w.id), [2], reason);
    f.system.finalize();
  }
});
