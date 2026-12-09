const {domainFailure}=require('./errors');
const {authHash,binding}=require('./identity');
function createNativePremium({store,now=Date.now}) {
  const validateDays=days=>{if(!Number.isInteger(days) || days<1 || days>3650)throw domainFailure('invalid_premium_grant');};
  async function update(auth,days,mode) {
    const hash=authHash(auth);if(mode!=='revoke')validateDays(days);
    return store.transaction(async tx=>{
      const profile=await binding(tx,hash);if(!profile)throw domainFailure('auth_account_not_found');
      const key='premium/'+profile.uid,old=await tx.get(key) ?? 0;
      const expiry=mode==='revoke'?0:(mode==='extend'?Math.max(now(),old):now())+days*86400000;
      await tx.set(key,expiry);return expiry;
    });
  }
  return {
    async get(auth,expectedAccount){
      const hash=authHash(auth);
      return store.transaction(async tx=>{
        const profile=await binding(tx,hash);
        if(expectedAccount && profile?.uid!==expectedAccount)throw domainFailure('session_binding_changed');
        return profile?(await tx.get('premium/'+profile.uid) ?? 0):0;
      });
    },
    async getMany(auths){
      if(!Array.isArray(auths) || new Set(auths).size>100)throw domainFailure('invalid_premium_auth');
      const entries=[...new Set(auths)].map(auth=>[auth,authHash(auth)]);
      return store.transaction(async tx=>{
        const result={};
        for(const [auth,hash] of entries){const profile=await binding(tx,hash);Object.defineProperty(result,auth,{value:profile?(await tx.get('premium/'+profile.uid) ?? 0):0,enumerable:true});}
        return result;
      });
    },
    extend:(auth,days)=>update(auth,days,'extend'),set:(auth,days)=>update(auth,days,'set'),revoke:auth=>update(auth,0,'revoke'),
  };
}
module.exports={createNativePremium};
