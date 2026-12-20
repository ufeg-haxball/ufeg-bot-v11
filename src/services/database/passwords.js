const {scrypt,randomBytes,timingSafeEqual,createCipheriv,createDecipheriv}=require('node:crypto');
const {promisify}=require('node:util');
const {domainFailure}=require('./errors');
const derive=promisify(scrypt);
function createPasswordCodec(hexKey) {
  const key=Buffer.from(hexKey,'hex');
  return {
    async protect(password,uid){
      const salt=randomBytes(16),digest=await derive(password,salt,64,{N:16384,r:8,p:1,maxmem:64*1024*1024});
      const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);
      cipher.setAAD(Buffer.from(uid));
      const copy=Buffer.concat([cipher.update(password,'utf8'),cipher.final()]);
      return {version:1,salt:salt.toString('base64'),hash:digest.toString('base64'),
        iv:iv.toString('base64'),tag:cipher.getAuthTag().toString('base64'),copy:copy.toString('base64')};
    },
    async verify(password,record){
      if(record?.version!==1)return false;
      const salt=Buffer.from(record.salt || '','base64'),expected=Buffer.from(record.hash || '','base64');
      if(salt.length!==16 || expected.length!==64)return false;
      const actual=await derive(password,salt,64,{N:16384,r:8,p:1,maxmem:64*1024*1024});
      return timingSafeEqual(actual,expected);
    },
    recover(record,uid){
      try {
        if(record?.version!==1)throw new Error();
        const cipher=createDecipheriv('aes-256-gcm',key,Buffer.from(record.iv,'base64'));
        cipher.setAAD(Buffer.from(uid));cipher.setAuthTag(Buffer.from(record.tag,'base64'));
        return Buffer.concat([cipher.update(Buffer.from(record.copy,'base64')),cipher.final()]).toString('utf8');
      }catch{throw domainFailure('password_copy_missing');}
    },
  };
}
module.exports={createPasswordCodec};
