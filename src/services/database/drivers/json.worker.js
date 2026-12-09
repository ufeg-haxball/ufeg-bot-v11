const {parentPort,workerData}=require('node:worker_threads');
const fs=require('node:fs');
const {dirname,basename,join}=require('node:path');
const {randomBytes,randomUUID}=require('node:crypto');
const file=workerData.file,keyFile=file+'.key';
let committed=new Map(),overlay,previous=null,poisoned=false;
const fail=code=>{throw Object.assign(new Error(code),{code});};

function atomicWrite(path,contents) {
  const temporary=path+'.tmp-'+randomUUID();let handle;
  try {
    handle=fs.openSync(temporary,'wx',0o600);fs.writeFileSync(handle,contents,'utf8');fs.fsyncSync(handle);
    fs.closeSync(handle);handle=undefined;fs.renameSync(temporary,path);
    if(process.platform!=='win32') {
      const directory=fs.openSync(dirname(path),'r');try{fs.fsyncSync(directory);}finally{fs.closeSync(directory);}
    }
  }finally{if(handle!==undefined)fs.closeSync(handle);try{fs.unlinkSync(temporary);}catch{}}
}
function persist(next) {
  const contents=JSON.stringify({format:'ufeg-json',version:1,records:Object.fromEntries(
    [...next].map(([key,value])=>[key,JSON.parse(value)]))},null,2)+'\n';
  try {
    if(previous!==null)atomicWrite(file+'.bak',previous);
    atomicWrite(file,contents);previous=contents;committed=next;
  }catch{poisoned=true;fail('database_write_failed');}
}
try {
  // These temporary files belong to this one database; the parent holds its
  // exclusive OS handle before cleanup or recovery can begin.
  const prefixes=[basename(file)+'.tmp-',basename(file)+'.bak.tmp-',basename(keyFile)+'.tmp-'];
  for(const name of fs.readdirSync(dirname(file)))if(prefixes.some(prefix=>name.startsWith(prefix)))fs.unlinkSync(join(dirname(file),name));
  const exists=fs.existsSync(file);
  if(!exists && fs.existsSync(file+'.bak'))fail('database_file_missing');
  if(exists) {
    try {
      previous=fs.readFileSync(file,'utf8');const value=JSON.parse(previous);
      if(value?.format!=='ufeg-json' || value.version!==1 || !value.records || typeof value.records!=='object' || Array.isArray(value.records))throw Error();
      committed=new Map(Object.entries(value.records).map(([key,item])=>{
        if(!key || key.length>512 || key.includes('\0'))throw Error();return [key,JSON.stringify(item)];
      }));
    }catch{fail('database_file_corrupt');}
  }
  let key=workerData.key;
  if(fs.existsSync(keyFile)) {
    const saved=fs.readFileSync(keyFile,'utf8').trim();
    if(!/^[a-f0-9]{64}$/iu.test(saved) || (key && saved.toLowerCase()!==key.toLowerCase()))fail('database_key_mismatch');
    key=saved;
  }else if(!key) {
    if(exists)fail('database_key_missing');
    key=randomBytes(32).toString('hex');atomicWrite(keyFile,key+'\n');
  }
  parentPort.postMessage({ready:true,key});
}catch(error){parentPort.postMessage({fatal:true,error:error.code?.startsWith('database_')?error.code:'database_error'});}

parentPort.on('message',({id,operation,key,value})=>{
  try {
    let result=null;
    if(operation==='close'){parentPort.postMessage({id,result});parentPort.close();return;}
    if(poisoned)fail('database_write_failed');
    if(operation==='setup') {
      if(!committed.has('_meta/mutex')){const next=new Map(committed);next.set('_meta/mutex','0');persist(next);}
    }else if(operation==='begin'){if(overlay)throw Error();overlay=new Map();}
    else if(operation==='rollback')overlay=undefined;
    else if(!overlay)throw Error();
    else if(operation==='get')result=overlay.has(key)?overlay.get(key):(committed.get(key) ?? null);
    else if(operation==='set') {
      const current=overlay.has(key)?overlay.get(key):(committed.get(key) ?? null);
      if(current!==value)overlay.set(key,value);
    }else if(operation==='scan') {
      const merged=new Map([...committed,...overlay]);
      result=[...merged].filter(([path,item])=>path.startsWith(key) && item!==null)
        .sort(([a],[b])=>a<b?-1:a>b?1:0).map(([record_key,value])=>({record_key,value}));
    }else if(operation==='commit') {
      if(overlay.size){const next=new Map(committed);for(const [key,value] of overlay){if(value===null)next.delete(key);else next.set(key,value);}persist(next);}
      overlay=undefined;
    }else throw Error();
    parentPort.postMessage({id,result});
  }catch(error){parentPort.postMessage({id,error:error.code?.startsWith('database_')?error.code:'database_error'});}
});
