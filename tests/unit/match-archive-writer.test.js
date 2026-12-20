const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { createMatchArchiveWriter } = require('../../src/football/match/match-archive.writer');

test('offline backlog replays by match completion, not lexicographic filename or restarted counter', async t => {
  const directory = await fs.mkdtemp(join(tmpdir(), 'match-order-test-'));
  let second;
  const first = createMatchArchiveWriter({ directory, stopOnFailure: true,
    getRepository: () => ({ async saveMatchArchive() { throw new Error('offline'); } }),
    scheduleTimeout: () => ({ unref() {} }), cancelTimeout() {} });
  t.after(async () => { await first.finalize(); await second?.finalize();
    await fs.rm(directory, { recursive: true, force: true }); });
  // The counter resets on restart, and 10 sorts before 2 lexicographically.
  for (const [matchId, endedAt] of [['match-2-old', 1000], ['match-10-old', 2000], ['match-1-new', 3000]]) {
    await first.enqueue({ matchId, endedAt, status: 'finished' });
  }
  await first.finalize();
  const delivered = [];
  second = createMatchArchiveWriter({ directory, stopOnFailure: true,
    getRepository: () => ({ async saveMatchArchive(match) { delivered.push(match.matchId); } }) });
  await second.start();
  assert.deepEqual(delivered, ['match-2-old', 'match-10-old', 'match-1-new']);
});

test('failed Firebase upload stays on disk and is restored after writer restart', async t => {
  const directory = await fs.mkdtemp(join(tmpdir(), 'match-outbox-test-'));
  const timers = [];
  const first = createMatchArchiveWriter({ directory,
    getRepository: () => ({ saveMatchArchive: async () => { throw new Error('offline'); } }),
    scheduleTimeout: callback => { timers.push(callback); return callback; }, cancelTimeout: () => {} });
  let second;
  t.after(async () => { await first.finalize(); await second?.finalize(); await fs.rm(directory, { recursive: true, force: true }); });
  await first.enqueue({ matchId: 'match-1-test', status: 'finished', players: [] });
  assert.deepEqual(await fs.readdir(directory), ['match-1-test.json']);
  assert.equal(timers.length, 1);
  await first.finalize();
  const saved = [];
  second = createMatchArchiveWriter({ directory,
    getRepository: () => ({ saveMatchArchive: async match => saved.push(match) }) });
  await second.start();
  assert.equal(saved[0].matchId, 'match-1-test');
  assert.deepEqual(await fs.readdir(directory), []);
});

test('queued archives are detached and serialized without overwriting one another', async t => {
  const directory = await fs.mkdtemp(join(tmpdir(), 'match-outbox-test-'));
  const saved = [];
  const writer = createMatchArchiveWriter({ directory,
    getRepository: () => ({ saveMatchArchive: async match => saved.push(match) }) });
  t.after(async () => { await writer.finalize(); await fs.rm(directory, { recursive: true, force: true }); });
  const match = { matchId: 'match-1-test', status: 'finished', players: [{ uid: 'u1' }] };
  const pending = writer.enqueue(match);
  match.players[0].uid = 'changed';
  await Promise.all([pending, writer.enqueue({ ...match, matchId: 'match-2-test' })]);
  assert.equal(saved.length, 2);
  assert.equal(saved[0].players[0].uid, 'u1');
  assert.notEqual(saved[0].matchId, saved[1].matchId);
});

test('a stalled upload cannot block the next match from being saved locally', async t => {
  const directory = await fs.mkdtemp(join(tmpdir(), 'match-outbox-test-'));
  let releaseUpload, enteredUpload;
  const gate = new Promise(resolve => { releaseUpload = resolve; });
  const entered = new Promise(resolve => { enteredUpload = resolve; });
  const writer = createMatchArchiveWriter({ directory,
    getRepository: () => ({ saveMatchArchive: async () => { enteredUpload(); await gate; } }) });
  t.after(async () => {
    releaseUpload(); await writer.flush(); await writer.finalize();
    await fs.rm(directory, { recursive: true, force: true });
  });
  void writer.enqueue({ matchId: 'match-1-test', status: 'finished' });
  await entered;
  void writer.enqueue({ matchId: 'match-2-test', status: 'finished' });
  let second;
  for (let attempt = 0; attempt < 100; attempt++) {
    try { second = JSON.parse(await fs.readFile(join(directory, 'match-2-test.json'), 'utf8')); break; }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.equal(second?.matchId, 'match-2-test');
});

test('large offline backlog reads one payload at a time and preserves completion order',async t=>{
  const directory=await fs.mkdtemp(join(tmpdir(),'match-backlog-test-'));
  const delivered=[];let active=0,maxActive=0;
  const originalRead=fs.readFile;
  const writer=createMatchArchiveWriter({directory,getRepository:()=>({async saveMatchArchive(match){
    assert.equal(match.details.length,8192);delivered.push(match.matchId);
  }})});
  t.after(async()=>{fs.readFile=originalRead;await writer.finalize();await fs.rm(directory,{recursive:true,force:true});});
  await Promise.all(Array.from({length:100},(_,i)=>fs.writeFile(join(directory,`match-${i}.json`),
    JSON.stringify({matchId:`match-${i}`,endedAt:1000-i,details:'x'.repeat(8192)}))));
  fs.readFile=async(...args)=>{
    active++;maxActive=Math.max(maxActive,active);
    try{return await originalRead(...args);}finally{active--;}
  };
  await writer.start();fs.readFile=originalRead;
  assert.equal(maxActive,1);
  assert.deepEqual(delivered,Array.from({length:100},(_,i)=>`match-${99-i}`));
  assert.deepEqual(await fs.readdir(directory),[]);
});
