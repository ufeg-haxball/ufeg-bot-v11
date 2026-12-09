const {isDeepStrictEqual}=require('node:util');
const {failure}=require('./errors');
function pathKeys(path,{empty=false}={}) {
  if(typeof path!=='string' || path.length>480 || (!empty && !path)
    || path.startsWith('/') || path.endsWith('/') || path.includes('//') || path.includes('\0'))throw failure('invalid_document_path');
  const keys=path?path.split('/'):[];
  if(keys.some(key=>['__proto__','constructor','prototype'].includes(key)))throw failure('invalid_document_path');
  return keys;
}
const bucket=keys=>keys.slice(0,keys[0]==='playerIdentities'?3:2).join('/');
function at(value,keys){for(const key of keys){if(!value || !Object.hasOwn(value,key))return null;value=value[key];}return value ?? null;}
function put(value,keys,next){
  const root=value && typeof value==='object' && !Array.isArray(value)?value:{};
  let node=root;
  for(const key of keys.slice(0,-1)) {
    if(!Object.hasOwn(node,key) || !node[key] || typeof node[key]!=='object')node[key]={};
    node=node[key];
  }
  if(next===null)delete node[keys.at(-1)];else node[keys.at(-1)]=next;
  return root;
}
async function read(tx,path) {
  const keys=pathKeys(path,{empty:true}),head=bucket(keys);
  if(path && head!==path)return at(await tx.get('doc/'+head),keys.slice(head.split('/').length));
  if(path){const exact=await tx.get('doc/'+path);if(exact!==null)return exact;}
  const rows=await tx.scan('doc/'+(path?path+'/':''));
  if(!rows.length)return null;
  let result={};
  for(const row of rows)result=put(result,row.key.slice(4+(path?path.length+1:0)).split('/'),row.value);
  return result;
}
async function write(tx,path,value) {
  const keys=pathKeys(path),head=bucket(keys);
  if(head===path){await tx.set('doc/'+head,value);return;}
  const root=put(await tx.get('doc/'+head),keys.slice(head.split('/').length),value);
  await tx.set('doc/'+head,root);
}
function object(value){if(!value || typeof value!=='object' || Array.isArray(value))throw failure('invalid_document_value');return value;}
function createDocumentStore(store) {
  return {async rpc(name,params={}) {
    return store.transaction(async tx=>{
      if(name==='room_document_get')return read(tx,params.p_path);
      if(name==='room_document_cas') {
        if(!isDeepStrictEqual(await read(tx,params.p_path),params.p_expected))return false;
        await write(tx,params.p_path,params.p_value);return true;
      }
      if(!['room_document_apply','room_document_compare_apply'].includes(name))throw failure('unsupported_database_operation');
      if(name==='room_document_compare_apply') {
        for(const [path,value] of Object.entries(object(params.p_expected)))if(!isDeepStrictEqual(await read(tx,path),value))return false;
      }
      for(const path of Object.keys(object(params.p_changes)).sort())await write(tx,path,params.p_changes[path]);
      return name==='room_document_compare_apply'?true:null;
    });
  }};
}
module.exports={createDocumentStore};
