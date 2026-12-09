const test=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {resolve}=require('node:path');
const vm=require('node:vm');
const {EventEmitter}=require('node:events');

function fixture({checkError,createError}={}) {
  const module={exports:{}},events=[],processEvents=new EventEmitter();
  processEvents.env={};processEvents.exit=()=>events.push('exit');
  let roomOptions,common;
  const database={repository:{},identity:{},premium:{},async check(){events.push('check');if(checkError)throw checkError;},async close(){events.push('database.close');}};
  const requireStub=name=>{
    if(name.endsWith('/season-best-eleven.config')) return { enabled: true };
    if(name.endsWith('/server.config'))return {loadServerSettings:()=>({room:{name:'test-room'},discord:{}})};
    if(name.endsWith('/room.config'))return {loadRoomSettings:value=>value};
    if(name.endsWith('/postgres-document.store'))return {async closePostgresDocumentStore(){throw Error('Wrong provider closed');}};
    if(name.endsWith('/services/database'))return {getDatabaseRuntime:()=>database};
    if(name.endsWith('/football-room.config'))return class {
      constructor(_API,options){events.push('room.config');roomOptions=options;}
      async finalize(){events.push('finalize');return [];}
    };
    if(name==='node-haxball')return ()=>({Room:{create(_params,options){events.push('room.create');common=options;if(createError)throw createError;return {};}}});
    throw Error('Unexpected bootstrap dependency '+name);
  };
  vm.runInNewContext(readFileSync(resolve(__dirname,'../../src/bootstrap/create-room.js'),'utf8'),
    {require:requireStub,module,process:processEvents,console:{log(){},error(){}},setTimeout,clearTimeout});
  return {start:module.exports.startProductionRoom,database,events,get options(){return roomOptions;},get common(){return common;},processEvents};
}
test('production boot checks the chosen database, injects all services and closes after room persistence',async()=>{
  const f=fixture();await f.start();
  assert.deepEqual(f.events,['check','room.config','room.create']);
  assert.equal(f.options.accountRepository,f.database.repository);
  assert.equal(f.options.sharedAccountService,f.database.identity);
  assert.equal(f.options.sharedPremium,f.database.premium);
  assert.equal(f.options.persistentAccountStorage,true,'production ban journal and streak store remain enabled');
  f.common.onClose('synthetic-close');
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(f.events.slice(-3),['finalize','database.close','exit']);
  assert.equal(f.processEvents.listenerCount('SIGINT'),0);
});
test('failed database checks never create a room and synchronous room creation failures close the provider',async()=>{
  for(const options of [{checkError:Object.assign(Error('check'),{code:'database_error'})},{createError:Error('room-create')}]) {
    const f=fixture(options);await assert.rejects(f.start(),options.checkError ?? options.createError);
    assert.equal(f.events.at(-1),'database.close');
    if(options.checkError)assert.ok(!f.events.includes('room.config'));
    assert.equal(f.processEvents.listenerCount('SIGTERM'),0);
  }
});
