const {readFileSync}=require('node:fs');
const {Pool}=require('pg');
const {failure,createQueue,safeError}=require('../errors');
function createSqlDriver(settings,{pool:injectedPool}={}) {
  const postgres=settings.provider==='postgres',queue=createQueue();
  const uri=new URL(settings.url);
  const ssl=settings.tls?{rejectUnauthorized:true,...(settings.caFile?{ca:readFileSync(settings.caFile,'utf8')}:{})}:false;
  let pool=injectedPool,closePromise;
  if(!pool && postgres) {
    for(const key of ['sslmode','sslrootcert','sslcert','sslkey','ssl'])uri.searchParams.delete(key);
    pool=new Pool({connectionString:uri.toString(),ssl,max:5,connectionTimeoutMillis:settings.timeoutMs,
      query_timeout:settings.timeoutMs,statement_timeout:settings.timeoutMs,
      idle_in_transaction_session_timeout:settings.timeoutMs,idleTimeoutMillis:30000,allowExitOnIdle:true});
    pool.on('error',()=>{});
  } else if(!pool) {
    pool=require('mysql2/promise').createPool({host:uri.hostname.replace(/^\[|\]$/gu,''),port:Number(uri.port)||3306,
      user:decodeURIComponent(uri.username),password:decodeURIComponent(uri.password),database:decodeURIComponent(uri.pathname.slice(1)),
      ...(ssl?{ssl:{...ssl,verifyIdentity:true}}:{}),connectionLimit:5,queueLimit:256,waitForConnections:true,connectTimeout:settings.timeoutMs,
      charset:'utf8mb4_bin',enableKeepAlive:true,decimalNumbers:true});
  }
  const query=async(client,sql,values=[])=>{
    if(postgres)return (await client.query(sql,values)).rows;
    // Transaction/DDL statements use the text protocol; application values
    // always use prepared parameters. Not every control statement is preparable.
    return (await client[values.length?'execute':'query']({sql,timeout:settings.timeoutMs},values))[0];
  };
  function classify(error){
    if(['42P01','ER_NO_SUCH_TABLE'].includes(error?.code))return failure('database_schema_not_installed');
    if(['57014','ER_LOCK_WAIT_TIMEOUT','ER_QUERY_TIMEOUT','PROTOCOL_SEQUENCE_TIMEOUT','ETIMEDOUT'].includes(error?.code))return failure('request_timeout');
    return safeError(error);
  }
  return {
    setup:()=>queue.run(async()=>{
      let client;
      try {
        client=postgres?await pool.connect():await pool.getConnection();
        await query(client,postgres?'CREATE TABLE IF NOT EXISTS ufeg_kv (record_key text PRIMARY KEY,value text NOT NULL)'
          :'CREATE TABLE IF NOT EXISTS ufeg_kv (record_key VARCHAR(512) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin PRIMARY KEY,value LONGTEXT NOT NULL) ENGINE=InnoDB');
        await query(client,postgres?"INSERT INTO ufeg_kv VALUES ('_meta/mutex','0') ON CONFLICT DO NOTHING"
          :"INSERT IGNORE INTO ufeg_kv VALUES ('_meta/mutex','0')");
      }catch(error){
        if(client && !postgres && error?.code==='PROTOCOL_SEQUENCE_TIMEOUT'){client.destroy();client=null;}
        throw classify(error);
      }finally{client?.release();}
    }),
    transaction:fn=>queue.run(async()=>{
      let client;
      try {
        client=postgres?await pool.connect():await pool.getConnection();
        if(!postgres){await query(client,'SET TRANSACTION ISOLATION LEVEL READ COMMITTED');await query(client,`SET SESSION innodb_lock_wait_timeout=${Math.max(1,Math.ceil(settings.timeoutMs/1000))}`);}
        await query(client,postgres?'BEGIN ISOLATION LEVEL READ COMMITTED':'BEGIN');
        const lock=await query(client,postgres?"SELECT pg_advisory_xact_lock(hashtextextended('ufeg-native-kv',0))"
          :"SELECT record_key FROM ufeg_kv WHERE record_key='_meta/mutex' FOR UPDATE");
        if(!postgres && !lock.length)throw failure('database_schema_not_installed');
        const mark=postgres?'$1':'?';
        const result=await fn({
          async get(key){return (await query(client,`SELECT value FROM ufeg_kv WHERE record_key=${mark}`,[key]))[0]?.value ?? null;},
          async set(key,value){
            if(value===null)await query(client,`DELETE FROM ufeg_kv WHERE record_key=${mark}`,[key]);
            else await query(client,postgres?'INSERT INTO ufeg_kv VALUES ($1,$2) ON CONFLICT(record_key) DO UPDATE SET value=excluded.value'
              :'INSERT INTO ufeg_kv VALUES (?,?) ON DUPLICATE KEY UPDATE value=VALUES(value)',[key,value]);
          },
          scan:prefix=>query(client,postgres?'SELECT record_key,value FROM ufeg_kv WHERE record_key COLLATE "C">=$1 AND record_key COLLATE "C"<$2 ORDER BY record_key COLLATE "C"'
            :'SELECT record_key,value FROM ufeg_kv WHERE record_key>=? AND record_key<? ORDER BY record_key',[prefix,prefix+'\uffff']),
        });
        await query(client,'COMMIT');return result;
      }catch(error){
        // A timed-out MySQL command can still be running on the server. Never
        // return that connection to the pool or retry an uncertain commit.
        if(client && !postgres && error?.code==='PROTOCOL_SEQUENCE_TIMEOUT'){client.destroy();client=null;}
        if(client)await query(client,'ROLLBACK').catch(()=>{});throw classify(error);
      }
      finally{client?.release();}
    }),
    close(){return closePromise ??=queue.close(()=>pool.end());},
  };
}
module.exports={createSqlDriver};
