const test=require('node:test');
const assert=require('node:assert/strict');
const {createFullFlowRoom}=require('../fixtures/full-flow-room');

test('a custom club name containing Penalty never changes warmup command rules', async t=>{
  const f=createFullFlowRoom({hostOperations:true});
  t.after(()=>f.close());await f.boot(1);
  assert.equal(f.config.currentMapType,'warmup');
  const session=f.config.playerSessions.get(1);
  session.joinedAt=Date.now()-120000;
  f.room.stadium.name='Penalty Club | My warmup';
  f.chat(1,'!afk');await f.settle();
  assert.equal(session.afk,true);
  assert.deepEqual(f.errors,[]);
});
