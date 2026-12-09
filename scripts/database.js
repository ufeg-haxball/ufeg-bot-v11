require('../config/server.config');
const {spawnSync}=require('node:child_process');
const {join}=require('node:path');
const {randomBytes,randomUUID}=require('node:crypto');
const {strict:assert}=require('node:assert');
const {databaseProvider}=require('../config/database.config');

async function smoke(database) {
  // Only this unique disposable document is written; no real account, password
  // or membership is touched, including when the command runs on production.
  const path='databaseSmoke/'+randomUUID(),rpc=database.documents.rpc;
  try {
    await rpc('room_document_apply',{p_changes:{[path]:{count:0}}});
    const race=await Promise.all([1,2].map(count=>rpc('room_document_cas',{
      p_path:path,p_expected:{count:0},p_value:{count}})));
    assert.deepEqual(race.sort(),[false,true]);
    console.log('Read/write and concurrent compare-and-swap: OK');
  } finally {
    await rpc('room_document_apply',{p_changes:{[path]:null}});
    assert.equal(await rpc('room_document_get',{p_path:path}),null);
  }
}
async function main(action=process.argv[2]) {
  if(action==='key'){console.log(randomBytes(32).toString('hex'));return;}
  if(!['setup','check','smoke'].includes(action))throw Object.assign(new Error('invalid_database_action'),{code:'invalid_database_action'});
  if(databaseProvider()==='supabase') {
    const scripts={setup:'setup-database.js',check:'check-supabase.js',smoke:'check-standalone-live.js'};
    const result=spawnSync(process.execPath,[join(__dirname,scripts[action]),...(action==='smoke'?['--run']:[])],{stdio:'inherit'});
    process.exitCode=result.status ?? 1;return;
  }
  const database=require('../src/services/database').getDatabaseRuntime();
  try {
    if(action==='setup')await database.setup();else await database.check();
    if(action==='smoke')await smoke(database);
    console.log(`${database.provider}: ${action} OK`);
  } finally {await database.close();}
}
if(require.main===module)main().catch(error=>{
  console.error('Database operation failed: '+(/^[a-zA-Z0-9_]+$/u.test(error.code || '')?error.code:'database_error'));
  process.exitCode=1;
});
module.exports={main,smoke};
