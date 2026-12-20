const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

function fixture(finalize, createError = null) {
  const module = { exports: {} };
  let common, deadline, grace, finalizeCalls = 0, poolCloseCalls = 0, disconnectCalls = 0;
  const processEvents = new EventEmitter();
  const exits = [], cancelled = [], errors = [];
  const requireStub = name => {
    if(name.endsWith('/season-best-eleven.config')) return { enabled: true };
    if (name.endsWith('/server.config')) return { loadServerSettings: () => ({}) };
    if (name === 'dotenv') return { config() {} };
    if (name.endsWith('/postgres-document.store')) return {
      async closePostgresDocumentStore() { poolCloseCalls++; },
    };
    if (name.endsWith('/room.config')) return {};
    if (name.endsWith('/football-room.config')) return class {
      finalize() { finalizeCalls++; return finalize(); }
    };
    throw Error(`Unexpected dependency ${name}`);
  };
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../../src/bootstrap/create-room.js'), 'utf8'),
    { require: requireStub, module, console, setTimeout, clearTimeout });
  let startError;
  try {module.exports.startRoom({
    API: { Room: { create(_params, options) { common = options;
      if(createError)throw createError;
      return { cancel() { disconnectCalls++; common.onClose('cancelled'); } }; } } }, settings: {},
    processEvents,
    logger: { log() {}, error(...args) { errors.push(args); } },
    exitProcess(code) { exits.push(code); },
    scheduleTimeout(callback, ms) { deadline = callback; grace = ms; return 123; },
    cancelTimeout(timer) { cancelled.push(timer); },
  });}catch(error){if(!createError)throw error;startError=error;}
  return { close: common.onClose, processEvents, debugDesync: common.debugDesync, expire: () => deadline(), exits, cancelled, errors,
    get grace() { return grace; }, get finalizeCalls() { return finalizeCalls; },
    startError,get poolCloseCalls() { return poolCloseCalls; }, get disconnectCalls() { return disconnectCalls; } };
}
const settle = () => new Promise(resolve => setImmediate(resolve));

test('synchronous native startup failures finalize constructed resources and remove process listeners',async()=>{
  const original=Error('synthetic_native_failure');
  for(let i=0;i<50;i++){
    const f=fixture(()=>Promise.resolve([]),original);await settle();
    assert.equal(f.startError,original);assert.equal(f.finalizeCalls,1);
    for(const event of ['SIGINT','SIGTERM','message'])assert.equal(f.processEvents.listenerCount(event),0);
    assert.deepEqual(f.exits,[]);
  }
  const f=fixture(()=>Promise.reject(Error('synthetic_cleanup_failure')),original);await settle();
  assert.equal(f.startError,original);assert.equal(f.errors.length,1);
});

test('production rooms enable native debugDesync for independent client state comparisons', () => {
  assert.equal(fixture(() => []).debugDesync, true);
});

test('closed room waits for persistence, then exits once for PM2 even with repeated close events', async () => {
  let resolve;
  const pending = new Promise(done => { resolve = done; });
  const f = fixture(() => pending);
  f.close('lost'); f.close('lost again');
  await settle();
  assert.equal(f.grace, 5000);
  assert.equal(f.finalizeCalls, 1);
  assert.equal(f.poolCloseCalls, 0, 'pending persistence keeps its pool available');
  assert.deepEqual(f.exits, []);
  resolve([{ status: 'fulfilled' }]); await settle();
  assert.deepEqual(f.exits, [1]);
  assert.equal(f.poolCloseCalls, 1, 'the pool closes after persistence finishes');
  assert.deepEqual(f.cancelled, [123]);
  f.expire();
  assert.deepEqual(f.exits, [1]);
});

test('stalled persistence cannot keep a disconnected room process alive', async () => {
  let resolve;
  const f = fixture(() => new Promise(done => { resolve = done; }));
  f.close('lost'); await settle(); f.expire();
  assert.deepEqual(f.exits, [1]);
  resolve([]); await settle();
  assert.deepEqual(f.exits, [1]);
});

for (const signal of ['SIGINT', 'SIGTERM', 'shutdown']) test(`${signal} stops new connections and drains persistence before a clean exit`, async () => {
  let resolve;
  const f = fixture(() => new Promise(done => { resolve = done; }));
  const send = () => signal === 'shutdown' ? f.processEvents.emit('message', 'shutdown') : f.processEvents.emit(signal);
  f.processEvents.emit('message', 'unrelated');
  assert.equal(f.disconnectCalls, 0);
  send(); send(); await settle();
  assert.equal(f.disconnectCalls, 1); assert.equal(f.finalizeCalls, 1);
  assert.equal(f.poolCloseCalls, 0); assert.deepEqual(f.exits, []);
  resolve([]); await settle();
  assert.equal(f.poolCloseCalls, 1); assert.deepEqual(f.exits, [0]);
  for (const event of ['SIGINT', 'SIGTERM', 'message']) assert.equal(f.processEvents.listenerCount(event), 0);
});

test('shutdown has a deadline if persistence stalls and does not switch to restart exit on native close', async () => {
  let resolve;
  const f = fixture(() => new Promise(done => { resolve = done; }));
  f.processEvents.emit('SIGTERM'); await settle(); f.expire();
  assert.deepEqual(f.exits, [0]);
  resolve([]); await settle();
  assert.deepEqual(f.exits, [0]); assert.equal(f.finalizeCalls, 1);
});

for (const mode of ['throw', 'reject', 'settled rejection']) test(`cleanup ${mode} still exits for restart`, async () => {
  const f = fixture(() => {
    if (mode === 'throw') throw Error('cleanup');
    if (mode === 'reject') return Promise.reject(Error('cleanup'));
    return [{ status: 'rejected', reason: { code: 'save_failed' } }];
  });
  f.close('lost'); await settle();
  assert.deepEqual(f.exits, [1]);
  assert.equal(f.finalizeCalls, 1);
  assert.equal(f.errors.length, 2);
  assert.deepEqual(f.cancelled, [123]);
});

test('production room finalization is awaitable and runs persistence hooks only once', async () => {
  const FootballRoomConfig = require('../../src/room/football-room.config');
  let resolve, calls = 0;
  const pending = new Promise(done => { resolve = done; });
  const config = new FootballRoomConfig({
    AllowFlags: { CreateRoom: 1, JoinRoom: 2 }, OperationType: { SendChat: 1 },
    RoomConfig: function RoomConfig() {},
  }, { enableMatchRecording: false, enableMatchResults: false, enableBanReports: false,
    handlers: { finalize() { calls++; return pending; } } });
  const first = config.finalize(), second = config.finalize();
  assert.equal(first, second);
  assert.equal(calls, 1);
  let completed = false;
  first.then(() => { completed = true; });
  await settle();
  assert.equal(completed, false);
  resolve();
  const results = await first;
  assert.equal(completed, true);
  assert.ok(results.every(result => result.status === 'fulfilled'));
});
