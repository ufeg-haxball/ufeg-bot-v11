const {parentPort,workerData}=require('node:worker_threads');
const {DatabaseSync}=require('node:sqlite');
let db;
try {
  db=new DatabaseSync(workerData.file);
  db.exec(`PRAGMA busy_timeout=${workerData.timeoutMs}; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;`);
  parentPort.postMessage({ready:true});
} catch {parentPort.postMessage({fatal:true});}
parentPort.on('message',({id,operation,key,value})=>{
  try {
    let result=null;
    if(operation==='setup') db.exec('CREATE TABLE IF NOT EXISTS ufeg_kv (record_key TEXT PRIMARY KEY, value TEXT NOT NULL); INSERT OR IGNORE INTO ufeg_kv VALUES (\'_meta/mutex\',\'0\');');
    else if(operation==='begin')db.exec('BEGIN IMMEDIATE');
    else if(operation==='commit')db.exec('COMMIT');
    else if(operation==='rollback')db.exec('ROLLBACK');
    else if(operation==='get')result=db.prepare('SELECT value FROM ufeg_kv WHERE record_key=?').get(key)?.value ?? null;
    else if(operation==='set') {
      if(value===null)db.prepare('DELETE FROM ufeg_kv WHERE record_key=?').run(key);
      else db.prepare('INSERT INTO ufeg_kv VALUES (?,?) ON CONFLICT(record_key) DO UPDATE SET value=excluded.value').run(key,value);
    } else if(operation==='scan')result=db.prepare('SELECT record_key,value FROM ufeg_kv WHERE record_key>=? AND record_key<? ORDER BY record_key').all(key,key+'\uffff');
    else if(operation==='close'){db.close();parentPort.postMessage({id,result});parentPort.close();return;}
    else throw new Error();
    parentPort.postMessage({id,result});
  } catch(error) {
    const code=String(error.message).includes('no such table')?'database_schema_not_installed'
      :String(error.message).includes('locked')?'request_timeout':'database_error';
    parentPort.postMessage({id,error:code});
  }
});
