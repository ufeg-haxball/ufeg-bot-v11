const test = require('node:test');
const assert = require('node:assert/strict');
const { physicsSnapshot, comparePhysics, createDesyncDiagnostics } = require('../../src/room/diagnostics/desync-diagnostics');

const state = () => ({ password: 'private-room', players: [{ id: 1, name: 'private-name',
  auth: 'private-auth', conn: 'private-conn', team: { id: 1 }, input: 8 }],
  gameState: { state: 1, redScore: 1, blueScore: 0, physicsState: {
    discs: [{ pos: { x: 12, y: 4 }, speed: { x: 3, y: 0 }, gravity: { x: 0, y: 0 }, radius: 7.8 }],
  } } });

test('foul and advantage transitions survive a busy physics ring without unbounded retention', async () => {
  const reports = [];
  const diagnostics = createDesyncDiagnostics({ getRoom: state, logger: { warn() {} },
    writeReport: async (_file, report) => reports.push(report) });
  diagnostics.record('foul_assessed', { foulId: 1, victimId: 2 });
  diagnostics.record('referee_decision', { decision: 'advantage_started' });
  diagnostics.record('referee_decision', { decision: 'advantage_recalled' });
  diagnostics.record('free_kick_awarded', { foulId: 1, restartId: 1 });
  for (let i = 0; i < 400; i++) diagnostics.record('setDiscProperties', { id: 0 });
  diagnostics.report({ map: 'little_match' });
  await diagnostics.finalize();
  assert.equal(reports[0].recent.length, 180);
  assert.deepEqual(reports[0].events.map(e => e.kind),
    ['foul_assessed', 'referee_decision', 'referee_decision', 'free_kick_awarded']);
  assert.ok(!JSON.stringify(reports).includes('private-'));
});

test('the same immutable stadium is checksummed once per snapshot, then checked afresh next time',()=>{
  let calls=0;const room=state(),stadium={calculateChecksum(){calls++;return new Uint8Array([calls]);}};
  room.stadium=stadium;room.gameState.stadium=stadium;
  const first=physicsSnapshot(room);assert.equal(calls,1);assert.deepEqual(first.stadiumChecksum,first.game.stadiumChecksum);
  physicsSnapshot(room);assert.equal(calls,2);
});
test('simultaneous sync notifications retain one pending full report, not an unbounded disk queue',async()=>{
  let done,writes=0;const d=createDesyncDiagnostics({getRoom:state,logger:{warn(){}},
    writeReport(){writes++;return new Promise(r=>done=r);}});
  for(let i=0;i<1000;i++)d.report({playerId:i});await Promise.resolve();
  assert.equal(writes,1);assert.equal(d.getState().pending,1);assert.equal(d.getState().suppressedReports,999);
  done();await d.finalize();assert.equal(d.getState().checkpoints,0);
});

test('debugDesync comparison reports the differing deterministic field without player identity data', () => {
  const host = state(), client = state();
  assert.deepEqual(comparePhysics(host, client), []);
  client.gameState.physicsState.discs[0].speed.x = 5;
  assert.deepEqual(comparePhysics(host, client), [{ field: 'state.game.discs.0.speed.x', host: 3, client: 5 }]);
  assert.ok(!JSON.stringify(physicsSnapshot(host)).includes('private-'));
});

test('native spectator colour slot may be null without losing diagnostic snapshots or team colour differences', async () => {
  const host = state(), client = state(), reports = [];
  host.teamColors = [null, { angle: 0, text: 0xffffff, inner: [0xff0000] },
    { angle: 0, text: 0xffffff, inner: [0x0000ff] }];
  client.teamColors = structuredClone(host.teamColors);
  assert.equal(physicsSnapshot(host).teamColors[0], null);
  assert.deepEqual(comparePhysics(host, client), []);
  client.teamColors[2].inner[0] = 0x000000;
  assert.deepEqual(comparePhysics(host, client), [{ field: 'state.teamColors.2.inner.0', host: 0x0000ff, client: 0 }]);
  const diagnostics = createDesyncDiagnostics({ getRoom: () => host, logger: { warn() {} },
    writeReport: async (_file, report) => reports.push(report) });
  diagnostics.event('onTeamGoal', [1], () => {}); diagnostics.report({ playerId: 1 });
  await diagnostics.finalize();
  assert.ok(reports[0].snapshot);
  assert.equal(reports[0].snapshotError, undefined);
  assert.equal(reports[0].checkpoints.length, 1);
});

test('diagnostics preserve callback behavior and native method receivers; retain bounded recent operations', async () => {
  const room = state(), writes = [];
  room.setDiscProperties = function (id, props) { assert.equal(this, room); return id + props.x; };
  const original = room.setDiscProperties;
  const diagnostics = createDesyncDiagnostics({ getRoom: () => room, logger: { warn() {} },
    writeReport: async (file, report) => writes.push({ file, report }) });
  diagnostics.attach();
  for (let i = 0; i < 220; i++) diagnostics.event('onTeamGoal', [1], () => {
    assert.equal(room.setDiscProperties(0, { x: i }), i);
  });
  diagnostics.report({ playerId: 1, map: 'match' });
  await diagnostics.finalize();
  assert.equal(room.setDiscProperties, original);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].report.recent.length, 180);
  assert.equal(writes[0].report.checkpoints.length, 12);
  assert.ok(writes[0].report.recent.some(e => e.source === 'onTeamGoal' && e.kind === 'setDiscProperties'));
  assert.ok(!JSON.stringify(writes).includes('private-'));
});

test('delayed desync reports retain goal and reset states without changing callback results', async () => {
  const room = state(), writes = [];
  const diagnostics = createDesyncDiagnostics({ getRoom: () => room, logger: { warn() {} },
    writeReport: async (_file, report) => writes.push(report) });
  assert.equal(diagnostics.event('onTeamGoal', [1], () => {
    room.gameState.state = 2;
    return 'native-goal-result';
  }), 'native-goal-result');
  diagnostics.event('onPositionsReset', [], () => {
    room.gameState.state = 0;
    room.gameState.physicsState.discs[0].pos.x = 0;
  });
  for (let i = 0; i < 120; i++) diagnostics.event('onGameTick', [], () => {});
  room.gameState.physicsState.discs[0].pos.x = 500;
  diagnostics.report({ playerId: 1 });
  await diagnostics.finalize();
  const report = writes[0];
  assert.equal(report.version, 2);
  assert.equal(report.checkpoints.find(c => c.kind === 'onTeamGoal').snapshot.game.state, 2);
  assert.equal(report.checkpoints.find(c => c.kind === 'onTeamGoal').snapshot.game.discs[0].pos.x, 12);
  assert.equal(report.checkpoints.find(c => c.kind === 'onPositionsReset').snapshot.game.discs[0].pos.x, 0);
  assert.equal(report.checkpoints.filter(c => c.kind === 'onGameTick').length, 2);
  assert.equal(report.snapshot.game.discs[0].pos.x, 500);
  assert.ok(!JSON.stringify(report).includes('private-'));
});

test('non-finite physics and mismatched disc counts are reported instead of throwing', () => {
  const host = state(), client = state();
  host.gameState.physicsState.discs[0].pos.x = NaN;
  client.gameState.physicsState.discs = [];
  assert.equal(physicsSnapshot(host).game.discs[0].pos.x, 'NaN');
  assert.ok(comparePhysics(host, client).some(d => d.field.endsWith('length')));
});

test('a failed checkpoint cannot interrupt native callbacks or replace their errors', async () => {
  const room = state();
  room.stadium = { calculateChecksum() { throw new Error('diagnostic failure'); } };
  const diagnostics = createDesyncDiagnostics({ getRoom: () => room });
  assert.equal(diagnostics.event('onTeamGoal', [1], () => 123), 123);
  const original = new Error('original gameplay error');
  assert.throws(() => diagnostics.event('onPositionsReset', [], () => { throw original; }),
    error => error === original);
  await diagnostics.finalize();
});

test('a failed physics snapshot still writes a report containing the preceding events', async () => {
  const room = state(), writes = [], notices = [];
  room.stadium = { calculateChecksum() { throw new Error('private-checksum-error'); } };
  const diagnostics = createDesyncDiagnostics({ getRoom: () => room,
    logger: { warn: (...args) => notices.push(args) },
    writeReport: async (_file, report) => writes.push(report) });
  diagnostics.event('onTeamGoal', [1], () => {});
  assert.doesNotThrow(() => diagnostics.report({ playerId: 1 }));
  await diagnostics.finalize();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].snapshot, null);
  assert.equal(writes[0].snapshotError, 'snapshot_failed');
  assert.ok(writes[0].events.some(e => e.kind === 'onTeamGoal'));
  assert.ok(!JSON.stringify(writes).includes('private-'));
  assert.equal(notices.at(-1)[0], '[DESYNC REPORT]');
});

test('diagnostics announce the absolute report directory when attached', async () => {
  const notices = [];
  const diagnostics = createDesyncDiagnostics({ getRoom: state, directory: 'logs/desync-test',
    logger: { warn: (...args) => notices.push(args) } });
  diagnostics.attach();
  assert.equal(notices.length, 1);
  assert.equal(notices[0][0], '[SYNC DIAGNOSTICS]');
  assert.equal(notices[0][1], require('node:path').resolve('logs/desync-test'));
  await diagnostics.finalize();
});

test('report write failures include a safe error code and path without unhandled rejections', async () => {
  const notices = [];
  const diagnostics = createDesyncDiagnostics({ getRoom: state,
    logger: { warn: (...args) => notices.push(args) },
    writeReport: async () => { throw Object.assign(new Error('private-write-error'), { code: 'EACCES' }); } });
  diagnostics.report({ playerId: 1 });
  await diagnostics.finalize();
  assert.equal(notices[0][0], '[DESYNC REPORT] write_failed');
  assert.equal(notices[0][1], 'EACCES');
  assert.ok(require('node:path').isAbsolute(notices[0][2]));
  assert.ok(!JSON.stringify(notices).includes('private-'));
});
