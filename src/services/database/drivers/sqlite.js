const {Worker}=require('node:worker_threads');
const {existsSync,mkdirSync}=require('node:fs');
const {dirname,join}=require('node:path');
const {failure,createQueue,safeError}=require('../errors');
function createSqliteDriver(settings) {
  const queue=createQueue(),requests=new Map();
  let worker,ready,sequence=0,closePromise,dead=false;
  function rejectAll(error){dead=true;for(const request of requests.values()){clearTimeout(request.timer);request.reject(error);}requests.clear();}
  function open(create=false) {
    if(dead)throw failure('database_closed');
    if(ready)return ready;
    if(settings.file!==':memory:') {
      if(!create && !existsSync(settings.file))throw failure('database_schema_not_installed');
      if(create)mkdirSync(dirname(settings.file),{recursive:true});
    }
    ready=new Promise((resolve,reject)=>{
      worker=new Worker(join(__dirname,'sqlite.worker.js'),{workerData:{file:settings.file,timeoutMs:settings.timeoutMs}});
      worker.on('message',message=>{
        if(message.ready){resolve();return;}
        if(message.fatal){reject(failure());rejectAll(failure());void worker.terminate();return;}
        const request=requests.get(message.id);if(!request)return;
        requests.delete(message.id);clearTimeout(request.timer);
        if(message.error)request.reject(failure(message.error));else request.resolve(message.result);
      });
      worker.on('error',()=>{reject(failure());rejectAll(failure());});
      worker.on('exit',()=>{reject(failure('database_closed'));rejectAll(failure('database_closed'));});
    });
    return ready;
  }
  async function send(operation,key,value){
    if(dead)throw failure('database_closed');
    const id=++sequence;
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{
        rejectAll(failure('request_timeout'));void worker.terminate();
      },settings.timeoutMs+1000);
      requests.set(id,{resolve,reject,timer});worker.postMessage({id,operation,key,value});
    });
  }
  const tx={get:key=>send('get',key),set:(key,value)=>send('set',key,value),scan:prefix=>send('scan',prefix)};
  return {
    setup:()=>queue.run(async()=>{await open(true);await send('setup');}),
    transaction:fn=>queue.run(async()=>{
      await open();await send('begin');
      try{const result=await fn(tx);await send('commit');return result;}
      catch(error){await send('rollback').catch(()=>{});throw safeError(error);}
    }),
    close(){return closePromise ??=queue.close(async()=>{if(!worker)return;await ready.catch(()=>{});if(!dead)await send('close');});},
  };
}
module.exports={createSqliteDriver};
