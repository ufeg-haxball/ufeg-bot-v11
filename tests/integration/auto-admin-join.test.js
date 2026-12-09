const test=require('node:test');
const assert=require('node:assert/strict');
// Synthetic credentials only; each test file has its own Node process.
const priorOwner=process.env.OWNER_AUTH,priorAdmins=process.env.ADMIN_AUTHS;
process.env.OWNER_AUTH='join-owner-auth';
process.env.ADMIN_AUTHS='join-admin-one,join-admin-two';
const {createFullFlowRoom}=require('../fixtures/full-flow-room');
const {createPlayerAccessSystem}=require('../../src/room/players/player-access.system');
const {isConfiguredAdminAuth}=require('../../config/room/admins.config');
if(priorOwner===undefined)delete process.env.OWNER_AUTH;else process.env.OWNER_AUTH=priorOwner;
if(priorAdmins===undefined)delete process.env.ADMIN_AUTHS;else process.env.ADMIN_AUTHS=priorAdmins;

function pendingRepository(){let resolve;
  const ready=new Promise(r=>{resolve=r;});
  return {repository:{async listTimedBans(){return [];},tryAutoLogin:()=>ready},
    release:()=>resolve({status:'unregistered'})};
}
function join(f,id,auth,{name='Person'+id,conn='auto-admin-conn-'+id}={}){
  const data=f.config.modifyPlayerDataBefore(id,name,'tr',null,conn,auth);assert.ok(data);
  f.sandbox.playerJoin(id,data[0][0],'tr',null,conn,auth);
}
function fixture(t){const pending=pendingRepository();const f=createFullFlowRoom({accountRepository:pending.repository});
  t.after(async()=>{pending.release();await f.close();});return f;
}

test('native join promotes owner and every configured admin before database/login completes; names do not grant rights',async t=>{
  const f=fixture(t);
  for(const [id,auth] of [[1,'join-owner-auth'],[2,'join-admin-one'],[3,'join-admin-two'],[4,'ordinary-auth']]){
    join(f,id,auth,{name:id===4?'Owner':'Person'+id});
  }
  await f.settle();
  for(const id of [1,2,3]){
    assert.equal(f.room.getPlayer(id).isAdmin,true);
    assert.equal(f.config.playerSessions.get(id).login,false,'grant does not wait for repository');
  }
  assert.equal(f.room.getPlayer(4).isAdmin,false);assert.equal(isConfiguredAdminAuth('join-owner-auth'),true);
  await new Promise(resolve=>setTimeout(resolve,130));
  for(const id of [1,2,3])assert.equal(f.room.getPlayer(id).isAdmin,true,'delayed join work must preserve configured admin');
  assert.deepEqual(f.errors,[]);
});

test('configured admin receives rights again on a fresh native connection',async t=>{
  const f=fixture(t);join(f,1,'join-admin-one');await f.settle();
  assert.equal(f.room.getPlayer(1).isAdmin,true);f.sandbox.playerLeave(1);await f.settle();
  join(f,5,'join-admin-one');await f.settle();assert.equal(f.room.getPlayer(5).isAdmin,true);
  assert.deepEqual(f.errors,[]);
});

test('a departing admin cannot promote an ordinary player reusing the same ID before the microtask',async t=>{
  const f=fixture(t);join(f,1,'join-owner-auth');f.sandbox.playerLeave(1);
  join(f,1,'ordinary-auth',{name:'Replacement',conn:'replacement-connection'});await f.settle();
  assert.equal(f.room.getPlayer(1).isAdmin,false);assert.deepEqual(f.errors,[]);
});

test('rejected invalid-name and duplicate-IP connections never receive automatic admin events',async t=>{
  const f=fixture(t),grants=[];const set=f.room.setPlayerAdmin;
  f.room.setPlayerAdmin=(id,value)=>{grants.push({id,value});return set(id,value);};
  join(f,1,'ordinary-auth',{conn:'shared-connection'});await f.settle();
  join(f,2,'join-admin-one',{conn:'shared-connection'});
  join(f,3,'join-admin-two',{name:'😀'});await f.settle();
  assert.ok(!f.room.getPlayer(2));assert.ok(!f.room.getPlayer(3));
  assert.deepEqual(grants,[]);assert.deepEqual(f.errors,[]);
});

test('delayed inherited-rights cleanup exempts configured auths and still strips ordinary inherited rights',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const pending=pendingRepository(),changes=[],players=new Map();
  const room={getPlayer:id=>players.get(id),sendAnnouncement(){},setPlayerAdmin(id,value){
    changes.push({id,value});players.get(id).isAdmin=value;}};
  const access=createPlayerAccessSystem({getRoom:()=>room,OperationType:{SendChat:1},accountRepository:pending.repository});
  t.after(()=>{access.finalize();pending.release();});
  for(const [id,auth] of [[1,'join-owner-auth'],[2,'ordinary-auth']]){
    const p={id,name:'Person'+id,auth,conn:'connection-'+id,team:0,isAdmin:true};players.set(id,p);access.handlePlayerJoin(p);
  }
  await Promise.resolve();t.mock.timers.tick(101);
  assert.equal(players.get(1).isAdmin,true);assert.equal(players.get(2).isAdmin,false);
  assert.deepEqual(changes,[{id:2,value:false}]);
});

test('logging into a configured owners account with an unlisted connection auth does not grant native admin',async t=>{
  const f=createFullFlowRoom({accountRepository:{async listTimedBans(){return [];},async tryAutoLogin(){return {
    status:'authenticated',account:{uid:'join-owner-auth',displayName:'Person1',normalizedName:'person1',language:'en',stats:{}}
  };}}});t.after(()=>f.close());
  join(f,1,'ordinary-auth');await f.settle();
  assert.equal(f.config.playerSessions.get(1).login,true);
  assert.equal(f.room.getPlayer(1).isAdmin,false);assert.deepEqual(f.errors,[]);
});
