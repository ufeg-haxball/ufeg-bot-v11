const {randomUUID}=require('node:crypto');
const {validateNickname:sharedValidateNickname,validatePassword,sha256}=require('../supabase/shared-account.service');
const {domainFailure}=require('./errors');
const fail=code=>{throw domainFailure(code);};
function validateNickname(value){try{return sharedValidateNickname(value);}catch(error){fail(error.code);}}
function authHash(auth){if(typeof auth!=='string' || !/^[a-zA-Z0-9_-]{1,128}$/u.test(auth))fail('missing_haxball_auth');return sha256(auth);}
const accountKey=uid=>'identity/account/'+uid;
const authKey=hash=>'identity/auth/'+hash;
const nickKey=name=>'identity/nick/'+sha256(name);
function current(ctx){if(ctx.isCurrent && !ctx.isCurrent())fail('stale_session');}
async function binding(tx,hash) {
  const link=await tx.get(authKey(hash));
  if(!link || link.revoked)return null;
  const profile=await tx.get(accountKey(link.uid));
  return profile?.authHash===hash?profile:null;
}
async function owner(tx,ctx) {
  const profile=await binding(tx,authHash(ctx.auth));
  if(!profile || profile.uid!==ctx.uid)fail('session_binding_changed');
  return profile;
}
async function lookupIn(tx,ctx) {
  const {displayName,nameKey}=validateNickname(ctx.nick),hash=authHash(ctx.auth);
  const linked=await binding(tx,hash),claim=await tx.get(nickKey(nameKey));
  if(claim && claim.uid!==linked?.uid) {
    const profile=await tx.get(accountKey(claim.uid));
    if(!profile?.passwordProtected)fail('identity_mismatch');
    return {status:'password_required',uid:claim.uid,language:profile.language,displayName,nameKey,authHash:hash};
  }
  return {status:linked?'authenticated':'unregistered',...(linked?{uid:linked.uid,language:linked.language}:{}),
    displayName,nameKey,authHash:hash};
}
function createNativeIdentity({store,codec,now=Date.now}) {
  async function run(ctx,fn){current(ctx);const result=await store.transaction(async tx=>{current(ctx);const value=await fn(tx);current(ctx);return value;});current(ctx);return result;}
  async function lookup(ctx){return run(ctx,tx=>lookupIn(tx,ctx));}
  async function join(ctx) {
    if(typeof ctx.conn!=='string' || !ctx.conn)fail('missing_haxball_conn');
    return run(ctx,async tx=>{
      const info=await lookupIn(tx,ctx);
      if(info.status==='password_required')return info;
      if(info.status==='authenticated') {
        const profile=await tx.get(accountKey(info.uid));
        await tx.set(accountKey(info.uid),{...profile,displayName:info.displayName,lastLoginAt:now()});
        return {...info,newAccount:false};
      }
      const uid=randomUUID(),language=String(ctx.flag).toLowerCase()==='tr'?'tr':'en';
      await tx.set(accountKey(uid),{uid,authHash:info.authHash,displayName:info.displayName,language,
        passwordProtected:false,createdAt:now(),lastLoginAt:now(),credentialRevision:0});
      await tx.set(authKey(info.authHash),{uid,revoked:false});
      return {status:'authenticated',uid,language,newAccount:true};
    });
  }
  async function consumeManualAttempt(ctx) {
    if(typeof ctx.conn!=='string' || !ctx.conn)fail('missing_haxball_conn');
    const name=validateNickname(ctx.nick),hash=authHash(ctx.auth);
    const allowed=await run(ctx,async tx=>{
      const stamp=now();let allowed=true;
      if((await tx.get('identity/throttleSweepAt') ?? 0)<=stamp) {
        for(const row of await tx.scan('throttle/'))if(row.value.started+60000<stamp)await tx.set(row.key,null);
        await tx.set('identity/throttleSweepAt',stamp+60000);
      }
      for(const [scope,key] of [['auth',hash],['nick',sha256(name.nameKey)],['conn',sha256(ctx.conn)]]) {
        const path=`throttle/${scope}/${key}`,old=await tx.get(path);
        const value=old && old.started+60000>=stamp?{...old,attempts:Math.min(1000000,old.attempts+1)}:{started:stamp,attempts:1};
        await tx.set(path,value);if(value.attempts>5)allowed=false;
      }
      return allowed;
    });
    if(!allowed)fail('rate_limited');
    return lookup(ctx);
  }
  async function registerPassword(ctx) {
    validatePassword(ctx.password);const info=await consumeManualAttempt(ctx);
    if(info.status!=='authenticated' || info.uid!==ctx.uid)fail('login_required');
    const credential=await codec.protect(ctx.password,ctx.uid);current(ctx);
    return run(ctx,async tx=>{
      const profile=await owner(tx,ctx),name=validateNickname(ctx.nick);
      if(profile.passwordProtected)fail('already_protected');
      if(await tx.get(nickKey(name.nameKey)))fail('nickname_taken');
      await tx.set(nickKey(name.nameKey),{uid:ctx.uid,displayName:name.displayName});
      await tx.set(accountKey(ctx.uid),{...profile,passwordProtected:true,credential,
        credentialRevision:profile.credentialRevision+1});
      return {uid:ctx.uid,status:'protected'};
    });
  }
  async function loginPassword(ctx) {
    validatePassword(ctx.password);const info=await consumeManualAttempt(ctx);
    if(!info.uid || info.status==='unregistered')fail('account_not_protected');
    const profile=await run(ctx,tx=>tx.get(accountKey(info.uid)));
    if(!profile?.passwordProtected)fail('account_not_protected');
    if(!await codec.verify(ctx.password,profile.credential))fail('invalid_credentials');
    return run(ctx,async tx=>{
      const latest=await tx.get(accountKey(info.uid));
      if(latest?.credentialRevision!==profile.credentialRevision)fail('credential_operation_stale');
      if((await tx.get(nickKey(info.nameKey)))?.uid!==info.uid)fail('protected_nick_not_found');
      const other=await binding(tx,info.authHash);
      if(other && other.uid!==info.uid && other.passwordProtected)fail('auth_bound_to_other_protected_account');
      if(latest.authHash!==info.authHash)await tx.set(authKey(latest.authHash),{uid:latest.uid,revoked:true});
      await tx.set(authKey(info.authHash),{uid:latest.uid,revoked:false});
      await tx.set(accountKey(latest.uid),{...latest,authHash:info.authHash,lastLoginAt:now()});
      return {status:'authenticated',uid:latest.uid,language:latest.language};
    });
  }
  async function verifyBinding(ctx){return run(ctx,async tx=>{const profile=await owner(tx,ctx);return {uid:profile.uid};});}
  async function getSavedPassword(ctx){
    const profile=await run(ctx,tx=>owner(tx,ctx));
    if(!profile.passwordProtected)fail('not_authenticated_or_protected');
    current(ctx);return codec.recover(profile.credential,profile.uid);
  }
  async function changePassword(ctx) {
    validatePassword(ctx.newPassword);
    const profile=await run(ctx,tx=>owner(tx,ctx));
    if(!profile.passwordProtected)fail('not_authenticated_or_protected');
    const credential=await codec.protect(ctx.newPassword,ctx.uid);current(ctx);
    return run(ctx,async tx=>{
      const latest=await owner(tx,ctx);
      if(latest.credentialRevision!==profile.credentialRevision)fail('credential_operation_stale');
      await tx.set(accountKey(ctx.uid),{...latest,credential,credentialRevision:latest.credentialRevision+1});
      return {uid:ctx.uid,status:'password_changed'};
    });
  }
  async function setLanguage(ctx) {
    if(!['tr','en'].includes(ctx.language))fail('invalid_language');
    return run(ctx,async tx=>{const profile=await owner(tx,ctx);await tx.set(accountKey(ctx.uid),{...profile,language:ctx.language});return {uid:ctx.uid,language:ctx.language};});
  }
  return {lookup,join,consumeManualAttempt,registerPassword,loginPassword,verifyBinding,getSavedPassword,changePassword,setLanguage};
}
module.exports={createNativeIdentity,binding,authHash,owner,accountKey,authKey,nickKey};
