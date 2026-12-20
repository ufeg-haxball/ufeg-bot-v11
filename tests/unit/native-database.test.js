const test=require('node:test');
const assert=require('node:assert/strict');
const {loadDatabaseSettings,databaseProvider}=require('../../config/database.config');
const {loadServerSettings}=require('../../config/server.config');
const {createSqlDriver}=require('../../src/services/database/drivers/sql');
const {createMongoDriver}=require('../../src/services/database/drivers/mongodb');
const {createQueue,domainFailure}=require('../../src/services/database/errors');
const {createPasswordCodec}=require('../../src/services/database/passwords');
const {encode}=require('../../src/services/database/records');
const key='35'.repeat(32),base={DATABASE_ENCRYPTION_KEY:key};

test('Supabase runtime uses one settings snapshot and closes only its own document pool',async t=>{
  const calls={},identity={},premium={},repository={},documents={close:async()=>{calls.closed=(calls.closed ?? 0)+1;}};
  t.mock.method(require('../../src/services/supabase/shared-account.service'),'createSharedAccountService',options=>{calls.identity=options;return identity;});
  t.mock.method(require('../../src/services/shared-premium'),'createSharedPremiumService',options=>{calls.premium=options;return premium;});
  t.mock.method(require('../../src/services/supabase/postgres-document.store'),'createPostgresDocumentStore',options=>{calls.documents=options;return documents;});
  t.mock.method(require('../../src/services/supabase/postgres-document.store'),'closePostgresDocumentStore',()=>assert.fail('unrelated global pool must stay open'));
  t.mock.method(require('../../src/services/supabase/player-account.repository'),'createPlayerAccountRepository',options=>{calls.repository=options;return repository;});
  t.mock.method(require('../../src/services/supabase/standalone-database'),'checkStandaloneDatabase',async options=>{calls.check=options;return {version:1};});
  const env={DATABASE_PROVIDER:'supabase',SUPABASE_URL:'https://synthetic.supabase.co',
    SUPABASE_SECRET_KEY:'sb_secret_synthetic',SUPABASE_DB_URL:'postgresql://synthetic@localhost/postgres',SUPABASE_DB_CA_FILE:'synthetic-ca.crt'};
  const snapshot={...env};
  const database=require('../../src/services/database').createDatabaseRuntime({env});
  env.SUPABASE_URL='https://changed.supabase.co';
  await database.check();
  assert.deepEqual(calls.identity,{url:snapshot.SUPABASE_URL,key:snapshot.SUPABASE_SECRET_KEY});
  assert.deepEqual(calls.premium,calls.identity);
  assert.deepEqual(calls.documents,{dbUrl:snapshot.SUPABASE_DB_URL,caFile:snapshot.SUPABASE_DB_CA_FILE});
  assert.equal(calls.repository.sharedAccountService,identity);assert.equal(calls.repository.documentStore,documents);
  assert.deepEqual(calls.check,{env:snapshot});
  assert.equal(database.identity,identity);assert.equal(database.premium,premium);assert.equal(database.repository,repository);
  await database.close();assert.equal(calls.closed,1);
});

test('JSON is the default without secrets and optional native options require no Supabase credentials',()=>{
  assert.equal(databaseProvider({}),'json');
  assert.equal(databaseProvider({DATABASE_PROVIDER:''}),'json');
  assert.equal(loadDatabaseSettings({}).key,'');
  assert.equal(loadServerSettings({HAXBALL_TOKEN:'test-token',OWNER_AUTH:'test-owner'},{requirePrivate:true}).databaseProvider,'json');
  assert.equal(databaseProvider({DATABASE_PROVIDER:'supabase'}),'supabase');
  for(const provider of ['postgres','mysql','sqlite','mongodb']) {
    const url=provider==='mongodb'?'mongodb://localhost:27017/?replicaSet=rs0':`${provider}://user:password@localhost/ufeg`;
    const settings=loadDatabaseSettings({...base,DATABASE_PROVIDER:provider,DATABASE_URL:url});
    assert.equal(settings.provider,provider);
    const room=loadServerSettings({...base,DATABASE_PROVIDER:provider,DATABASE_URL:url,HAXBALL_TOKEN:'fake-token',OWNER_AUTH:'fake-owner'},{requirePrivate:true});
    assert.equal(room.databaseProvider,provider);
  }
});
test('invalid database configuration never echoes credentials or private URLs',()=>{
  for(const env of [{DATABASE_PROVIDER:'unknown-private-provider'},
    {DATABASE_PROVIDER:'sqlite',DATABASE_ENCRYPTION_KEY:'private-key'},
    {...base,DATABASE_PROVIDER:'mysql',DATABASE_URL:'postgres://private:password@host/db'},
    {...base,DATABASE_PROVIDER:'postgres',DATABASE_URL:'https://private:password@host/db'},
    {...base,DATABASE_PROVIDER:'postgres',DATABASE_URL:'postgres://private:password@host/'},
    {...base,DATABASE_PROVIDER:'mysql',DATABASE_URL:'mysql://host/db',DATABASE_TIMEOUT_MS:'NaN'},
    {...base,DATABASE_PROVIDER:'mongodb',DATABASE_URL:'mongodb://host/db?tlsInsecure=true'},
    {...base,DATABASE_PROVIDER:'mongodb',DATABASE_URL:'mongodb://host/db',MONGODB_DATABASE:'bad/name'}]) {
    assert.throws(()=>loadDatabaseSettings(env),error=>{
      assert.equal(error.code,'invalid_database_configuration');assert.doesNotMatch(error.message,/private|password|:\/\//u);return true;
    });
  }
});
test('TLS verifies remote hosts by default and local TLS can be explicitly enabled',()=>{
  for(const provider of ['postgres','mysql','mongodb']) {
    const protocol=provider==='postgres'?'postgresql':provider;
    assert.equal(loadDatabaseSettings({...base,DATABASE_PROVIDER:provider,DATABASE_URL:`${protocol}://remote.test/db`}).tls,true);
    assert.equal(loadDatabaseSettings({...base,DATABASE_PROVIDER:provider,DATABASE_URL:`${protocol}://localhost/db`}).tls,false);
    assert.equal(loadDatabaseSettings({...base,DATABASE_PROVIDER:provider,DATABASE_URL:`${protocol}://localhost/db`,DATABASE_TLS:'true'}).tls,true);
  }
  assert.equal(loadDatabaseSettings({...base,DATABASE_PROVIDER:'mongodb',DATABASE_URL:'mongodb://[::1]:27017/db'}).tls,false);
  assert.throws(()=>loadDatabaseSettings({...base,DATABASE_PROVIDER:'mongodb',DATABASE_URL:'mongodb://host/db?TLSALLOWINVALIDCERTIFICATES=true'}),{code:'invalid_database_configuration'});
});

for(const provider of ['postgres','mysql'])test(`${provider} driver rolls back, parameterizes writes and releases failed connections`,async()=>{
  const calls=[];let released=0,ended=0;
  async function query(command,values) {
    const sql=typeof command==='string'?command:command.sql;calls.push({sql,values});
    const rows=sql.startsWith('SELECT value')?[{value:'"stored"'}]:sql.includes('FOR UPDATE')?[{record_key:'_meta/mutex'}]:[];
    return provider==='postgres'?{rows}:[rows,[]];
  }
  const connection={query,execute:query,release(){released++;}};
  const pool={connect:async()=>connection,getConnection:async()=>connection,end:async()=>{ended++;}};
  const settings={provider,url:`${provider}://user:password@localhost/db`,tls:false,timeoutMs:1000};
  const driver=createSqlDriver(settings,{pool});
  await driver.setup();
  const malicious="value'); DROP TABLE ufeg_kv;--";
  const value=await driver.transaction(async tx=>{await tx.set(malicious,'"test"');return tx.get('record');});
  assert.equal(value,'"stored"');
  assert.ok(calls.some(call=>call.values?.[0]===malicious));assert.ok(calls.every(call=>!call.sql.includes(malicious)));
  await assert.rejects(driver.transaction(async()=>{throw domainFailure('session_binding_changed');}),{code:'session_binding_changed'});
  assert.equal(calls.at(-1).sql,'ROLLBACK');assert.equal(released,3);
  await driver.close();assert.equal(ended,1);await assert.rejects(driver.transaction(()=>{}),{code:'database_closed'});
  const broken=createSqlDriver(settings,{pool:{...pool,connect:async()=>{throw new Error('private-password');},getConnection:async()=>{throw new Error('private-password');}}});
  await assert.rejects(broken.setup(),{code:'database_error',message:'database_error'});await broken.close();
});
test('MySQL destroys a timed-out connection instead of returning an uncertain transaction to the pool',async()=>{
  let destroyed=0,released=0;
  const connection={async query({sql}){if(sql==='BEGIN')throw Object.assign(new Error('private'),{code:'PROTOCOL_SEQUENCE_TIMEOUT'});return [[],[]];},destroy(){destroyed++;},release(){released++;}};
  const driver=createSqlDriver({provider:'mysql',url:'mysql://localhost/db',tls:false,timeoutMs:1000},
    {pool:{getConnection:async()=>connection,end:async()=>{}}});
  await assert.rejects(driver.transaction(()=>{}),{code:'request_timeout'});
  assert.equal(destroyed,1);assert.equal(released,0);await driver.close();
});
test('MySQL TLS verifies certificate identity and uses configured, bounded pool options',async t=>{
  const mysql=require('mysql2/promise');let options;
  t.mock.method(mysql,'createPool',value=>{options=value;return {end:async()=>{}};});
  const driver=createSqlDriver({provider:'mysql',url:'mysql://synthetic:encoded%40password@db.example.test/ufeg',tls:true,timeoutMs:1200});
  assert.equal(options.ssl.rejectUnauthorized,true);assert.equal(options.ssl.verifyIdentity,true);
  assert.equal(options.host,'db.example.test');assert.equal(options.password,'encoded@password');
  assert.equal(options.connectionLimit,5);assert.equal(options.queueLimit,256);assert.equal(options.connectTimeout,1200);
  await driver.close();
});

function mongoFixture({standalone=false}={}) {
  const data=new Map(),events=[];let closed=0,ended=0,transactionOptions;
  const collection={
    async updateOne(filter,change,options){events.push(['update',filter,change,options]);
      if(filter._id==='_meta/mutex')return {matchedCount:1};data.set(filter._id,change.$set.value);return {matchedCount:1};},
    async findOne(filter,options){events.push(['read',options]);return data.has(filter._id)?{value:data.get(filter._id)}:null;},
    async deleteOne(filter){data.delete(filter._id);},
    find(filter,options){events.push(['scan',options]);return {sort(){return this;},async toArray(){return [...data].filter(([key])=>key>=filter._id.$gte && key<filter._id.$lt).map(([key,value])=>({_id:key,value}));}};},
  };
  const session={async withTransaction(fn,options){transactionOptions=options;return fn();},async endSession(){ended++;}};
  const db={admin:()=>({command:async()=>standalone?{}:{setName:'rs0'}}),listCollections:()=>({hasNext:async()=>true}),collection:()=>collection};
  const client={connect:async()=>{},db:()=>db,startSession:()=>session,close:async()=>{closed++;}};
  return {client,events,get ended(){return ended;},get closed(){return closed;},get transactionOptions(){return transactionOptions;},session};
}
test('MongoDB requires a replica set and uses sessions with majority transactions',async()=>{
  const settings={provider:'mongodb',url:'mongodb://localhost',name:'ufeg_test',tls:false,timeoutMs:1000};
  const f=mongoFixture(),driver=createMongoDriver(settings,{client:f.client});
  await driver.setup();
  assert.equal(await driver.transaction(async tx=>{await tx.set('a/key','"value"');return tx.get('a/key');}),'"value"');
  assert.equal(f.transactionOptions.writeConcern.w,'majority');
  assert.equal(f.transactionOptions.readConcern.level,'snapshot');assert.equal(f.ended,1);
  assert.ok(f.events.filter(([type,,change])=>type==='update' && change.$set).every(item=>item[3].session===f.session));
  assert.equal(f.events.find(([type])=>type==='read')[1].session,f.session);
  await assert.rejects(driver.transaction(()=>{throw domainFailure('session_binding_changed');}),{code:'session_binding_changed'});
  assert.equal(f.ended,2);await driver.close();assert.equal(f.closed,1);
  const standalone=mongoFixture({standalone:true}),unsupported=createMongoDriver(settings,{client:standalone.client});
  await assert.rejects(unsupported.setup(),{code:'mongodb_replica_set_required'});await unsupported.close();
});
test('password hashes have independent salts, encrypted recovery copies and authenticated account binding',async()=>{
  const codec=createPasswordCodec(key),a=await codec.protect('test-password','first'),b=await codec.protect('test-password','second');
  assert.notEqual(a.hash,b.hash);assert.ok(!JSON.stringify(a).includes('test-password'));
  assert.equal(await codec.verify('test-password',a),true);assert.equal(await codec.verify('wrong-password',a),false);
  assert.equal(codec.recover(a,'first'),'test-password');
  assert.throws(()=>codec.recover(a,'second'),{code:'password_copy_missing'});
  assert.throws(()=>createPasswordCodec('49'.repeat(32)).recover(a,'first'),{code:'password_copy_missing'});
});
test('database queue is bounded, serial and drains during close even after a failed job',async()=>{
  const queue=createQueue(2),events=[];let release;
  const gate=new Promise(resolve=>{release=resolve;});
  const a=queue.run(async()=>{await gate;events.push('first');throw domainFailure('expected');});
  const rejected=assert.rejects(a,{code:'expected'});
  const b=queue.run(()=>events.push('second'));
  await assert.rejects(queue.run(()=>{}),{code:'database_queue_full'});
  const closing=queue.close(()=>events.push('closed'));release();await rejected;await b;await closing;
  assert.deepEqual(events,['first','second','closed']);await assert.rejects(queue.run(()=>{}),{code:'database_closed'});
});
test('invalid JSON numbers and oversized or circular records are rejected before writing',()=>{
  for(const value of [NaN,Infinity,{x:NaN},'x'.repeat(8*1024*1024)])assert.throws(()=>encode(value),{code:'invalid_document_value'});
  const circular={};circular.self=circular;assert.throws(()=>encode(circular),{code:'invalid_document_value'});
});
