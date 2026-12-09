const {Worker}=require('node:worker_threads');
const {mkdir,realpath}=require('node:fs/promises');
const {dirname,basename,join}=require('node:path');
const {createHash}=require('node:crypto');
const {createServer}=require('node:net');
const {tmpdir}=require('node:os');
const {failure,createQueue,safeError}=require('../errors');

// OS-owned IPC handles prevent two writers without stale lock files on
// Windows/Linux. They carry no data, expose no TCP port and die with the process.
async function lockFile(file) {
  await mkdir(dirname(file),{recursive:true});
  let canonical;
  try {canonical=await realpath(file);}catch(error){
    if(error.code!=='ENOENT')throw error;
    canonical=join(await realpath(dirname(file)),basename(file));
  }
  const digest=createHash('sha256').update(process.platform==='win32'?canonical.toLowerCase():canonical).digest('hex');
  const address=process.platform==='win32'?'\\\\.\\pipe\\ufeg-json-'+digest
    :process.platform==='linux'?'\0ufeg-json-'+digest:join(tmpdir(),'ufeg-json-'+digest.slice(0,32)+'.sock');
  const server=createServer(socket=>socket.destroy());
  await new Promise((resolve,reject)=>{
    server.once('error',error=>reject(failure(['EADDRINUSE','EACCES'].includes(error.code)?'database_in_use':'database_error')));
    server.listen(address,resolve);
  });
  return {file:canonical,release:()=>new Promise(resolve=>server.close(()=>resolve()))};
}

function createJsonDriver(settings) {
  const queue=createQueue(),requests=new Map();
  let worker,ready,lock,sequence=0,dead=false,closePromise;
  function rejectAll(error){dead=true;for(const item of requests.values()){clearTimeout(item.timer);item.reject(error);}requests.clear();}
  function open() {
    if(dead)throw failure('database_closed');
    return ready ??= (async()=>{
      try {
        lock=await lockFile(settings.file);
        return await new Promise((resolve,reject)=>{
          const startup=setTimeout(()=>{reject(failure('request_timeout'));rejectAll(failure('request_timeout'));void worker.terminate();},settings.timeoutMs+1000);
          worker=new Worker(join(__dirname,'json.worker.js'),{workerData:{file:lock.file,key:settings.key}});
          worker.on('message',message=>{
            if(message.ready){clearTimeout(startup);resolve(message.key);return;}
            if(message.fatal){clearTimeout(startup);const error=failure(message.error);reject(error);rejectAll(error);void worker.terminate();return;}
            const item=requests.get(message.id);if(!item)return;
            requests.delete(message.id);clearTimeout(item.timer);
            if(message.error)item.reject(failure(message.error));else item.resolve(message.result);
          });
          worker.on('error',()=>{clearTimeout(startup);reject(failure());rejectAll(failure());});
          worker.on('exit',()=>{clearTimeout(startup);reject(failure('database_closed'));rejectAll(failure('database_closed'));});
        });
      }catch(error){throw safeError(error);}
    })();
  }
  function send(operation,key,value) {
    if(dead)return Promise.reject(failure('database_closed'));
    const id=++sequence;
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{rejectAll(failure('request_timeout'));void worker.terminate();},settings.timeoutMs+1000);
      requests.set(id,{resolve,reject,timer});worker.postMessage({id,operation,key,value});
    });
  }
  const tx={get:key=>send('get',key),set:(key,value)=>send('set',key,value),scan:prefix=>send('scan',prefix)};
  return {
    getEncryptionKey:()=>open(),
    setup:()=>queue.run(async()=>{await open();await send('setup');}),
    transaction:fn=>queue.run(async()=>{
      await open();await send('begin');
      try {const result=await fn(tx);await send('commit');return result;}
      catch(error){await send('rollback').catch(()=>{});throw safeError(error);}
    }),
    close(){return closePromise ??=queue.close(async()=>{
      try {if(ready)await ready.catch(()=>{});if(worker){if(!dead)await send('close');await worker.terminate();}}
      finally{await lock?.release();}
    });},
  };
}
module.exports={createJsonDriver};
