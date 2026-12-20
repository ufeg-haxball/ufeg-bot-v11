const {randomUUID,createHmac,timingSafeEqual}=require('node:crypto');
const {loadDatabaseSettings}=require('../../../config/database.config');
const {failure}=require('./errors');
const {records}=require('./records');
const INSTALLATION='_meta/installation';

function createDatabaseRuntime({env=process.env,driver:injectedDriver,now=Date.now}={}) {
  const settings=loadDatabaseSettings(env);
  if(settings.provider==='supabase') {
    const {createSharedAccountService}=require('../supabase/shared-account.service');
    const {createPlayerAccountRepository}=require('../supabase/player-account.repository');
    const {createSharedPremiumService}=require('../shared-premium');
    const {createPostgresDocumentStore}=require('../supabase/postgres-document.store');
    // Keep identity, VIP, document queries and preflight on the same installation,
    // including callers that supply an env object instead of process.env.
    const connectionEnv={...env,SUPABASE_DB_CA_FILE:env.SUPABASE_DB_CA_FILE
      || require('node:path').resolve(__dirname,'../../../supabase/setup/certs/prod-ca-2021.crt')};
    const credentials={url:connectionEnv.SUPABASE_URL || '',
      key:connectionEnv.SUPABASE_SECRET_KEY || connectionEnv.SUPABASE_SERVICE_ROLE_KEY || ''};
    const identity=createSharedAccountService(credentials),premium=createSharedPremiumService(credentials);
    const documents=createPostgresDocumentStore({dbUrl:connectionEnv.SUPABASE_DB_URL || '',
      caFile:connectionEnv.SUPABASE_DB_CA_FILE});
    return {provider:'supabase',identity,premium,documents,
      repository:createPlayerAccountRepository({sharedAccountService:identity,documentStore:documents}),
      check:()=>require('../supabase/standalone-database').checkStandaloneDatabase({env:connectionEnv}),
      close:()=>documents.close()};
  }
  const driver=injectedDriver ?? (settings.provider==='json'
    ?require('./drivers/json').createJsonDriver(settings):settings.provider==='sqlite'
    ?require('./drivers/sqlite').createSqliteDriver(settings)
    :settings.provider==='mongodb'?require('./drivers/mongodb').createMongoDriver(settings)
      :require('./drivers/sql').createSqlDriver(settings));
  let keyPromise;
  const resolveKey=()=>keyPromise ??=Promise.resolve(settings.provider==='json'?driver.getEncryptionKey():settings.key);
  const fingerprint=async()=>createHmac('sha256',Buffer.from(await resolveKey(),'hex')).update('ufeg-native-key-check-v1').digest('hex');
  let checked;
  async function verify(value) {
    if(!value)throw failure('database_schema_not_installed');
    if(value.version!==1 || value.provider!==settings.provider)throw failure('database_schema_incompatible');
    if(typeof value.keyCheck!=='string' || !/^[a-f0-9]{64}$/u.test(value.keyCheck)
      || !timingSafeEqual(Buffer.from(value.keyCheck),Buffer.from(await fingerprint())))throw failure('database_key_mismatch');
    return {provider:settings.provider,version:1};
  }
  const verifyInstalled=()=>driver.transaction(async raw=>verify(await records(raw).get(INSTALLATION)));
  const check=()=>checked ??=(settings.provider==='json'?install():verifyInstalled())
    .catch(error=>{checked=undefined;throw error;});
  const store={async transaction(fn){await check();return driver.transaction(raw=>fn(records(raw)));}};
  async function install() {
    await driver.setup();
    await driver.transaction(async raw=>{
      const tx=records(raw),existing=await tx.get(INSTALLATION);
      if(existing){await verify(existing);return;}
      if((await raw.scan('')).some(row=>row.record_key!=='_meta/mutex'))throw failure('database_initialization_conflict');
      await tx.set(INSTALLATION,{id:randomUUID(),provider:settings.provider,version:1,createdAt:now(),keyCheck:await fingerprint()});
    });
    return verifyInstalled();
  }
  async function setup(){const result=await install();checked=Promise.resolve(result);return result;}
  let codecPromise;
  const getCodec=()=>codecPromise ??=resolveKey().then(key=>require('./passwords').createPasswordCodec(key));
  const codec=Object.fromEntries(['protect','verify','recover'].map(method=>[method,async(...args)=>(await getCodec())[method](...args)]));
  const identity=require('./identity').createNativeIdentity({store,codec,now});
  const premium=require('./premium').createNativePremium({store,now});
  const documents=require('./documents').createDocumentStore(store);
  const repository=require('../supabase/player-account.repository').createPlayerAccountRepository({
    sharedAccountService:identity,documentStore:documents});
  return {provider:settings.provider,identity,premium,repository,documents,store,setup,check,close:()=>driver.close()};
}
let singleton;
function getDatabaseRuntime(){return singleton ??=createDatabaseRuntime();}
async function closeDatabase(){const instance=singleton;singleton=undefined;await instance?.close();}
function getConfiguredAccountRepository({sharedAccountService}={}) {
  return sharedAccountService
    ?require('../supabase/player-account.repository').createPlayerAccountRepository({sharedAccountService})
    :getDatabaseRuntime().repository;
}
module.exports={createDatabaseRuntime,getDatabaseRuntime,closeDatabase,getConfiguredAccountRepository};
