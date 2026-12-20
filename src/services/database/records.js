const {failure}=require('./errors');
function validateKey(key) {
  if(typeof key!=='string' || !key || key.length>512 || key.includes('\0'))throw failure('invalid_document_path');
}
function encode(value) {
  let data;
  try {data=JSON.stringify(value,(_,item)=>{
    if(typeof item==='number' && !Number.isFinite(item))throw new Error();return item;
  });}catch{throw failure('invalid_document_value');}
  if(data===undefined || Buffer.byteLength(data)>8*1024*1024)throw failure('invalid_document_value');
  return data;
}
function records(raw) {
  return {
    async get(key){validateKey(key);const value=await raw.get(key);return value===null?null:JSON.parse(value);},
    async set(key,value){validateKey(key);await raw.set(key,value===null?null:encode(value));},
    async scan(prefix){validateKey(prefix);return (await raw.scan(prefix)).map(row=>({key:row.record_key,value:JSON.parse(row.value)}));},
  };
}
module.exports={records,encode,validateKey};
