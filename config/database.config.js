const { resolve } = require('node:path');
const fail = key => { throw Object.assign(new Error(`${key}: veritabanı ayarını kontrol edin.`), {code:'invalid_database_configuration'}); };
function databaseProvider(env=process.env) {
  const provider=String(env.DATABASE_PROVIDER || 'json').trim().toLowerCase();
  if (!['json','supabase','postgres','mysql','sqlite','mongodb'].includes(provider)) fail('DATABASE_PROVIDER');
  return provider;
}
function loadDatabaseSettings(env=process.env) {
  const provider=databaseProvider(env);
  if(provider==='supabase') return {provider};
  const key=String(env.DATABASE_ENCRYPTION_KEY || '').trim();
  if((provider!=='json' || key) && !/^[a-f0-9]{64}$/iu.test(key)) fail('DATABASE_ENCRYPTION_KEY');
  const timeoutMs=Number(env.DATABASE_TIMEOUT_MS || 10000);
  if(!Number.isInteger(timeoutMs) || timeoutMs<1000 || timeoutMs>60000) fail('DATABASE_TIMEOUT_MS');
  const settings={provider,key,timeoutMs,caFile:String(env.DATABASE_CA_FILE || '').trim()};
  if(provider==='json') {
    const file=String(env.JSON_FILE || 'data/database/ufeg.json').trim();
    if(!file || file.includes('\0')) fail('JSON_FILE');
    return {...settings,file:resolve(file)};
  }
  if(provider==='sqlite') {
    const file=String(env.SQLITE_FILE || 'data/database/ufeg.sqlite').trim();
    if(!file || file.includes('\0')) fail('SQLITE_FILE');
    return {...settings,file:file===':memory:'?file:resolve(file)};
  }
  settings.url=String(env.DATABASE_URL || '').trim();
  let host;
  if(provider==='mongodb') {
    if(!/^mongodb(?:\+srv)?:\/\//u.test(settings.url)) fail('DATABASE_URL');
    settings.name=String(env.MONGODB_DATABASE || 'ufeg_bot').trim();
    if(!/^[a-zA-Z0-9_-]{1,63}$/u.test(settings.name)) fail('MONGODB_DATABASE');
    const options=new URLSearchParams(settings.url.split('?')[1] || '');
    for(const [option,value] of options) {
      if(['tlsinsecure','tlsallowinvalidcertificates','tlsallowinvalidhostnames'].includes(option.toLowerCase())
        && value.toLowerCase()==='true') fail('DATABASE_URL');
    }
    host=settings.url.replace(/^mongodb(?:\+srv)?:\/\/(?:[^@]*@)?/u,'').match(/^(\[[^\]]+\]|[^/:,?]+)/u)?.[1];
    if(!host) fail('DATABASE_URL');
  } else {
    let url; try {url=new URL(settings.url);} catch {fail('DATABASE_URL');}
    if(!(provider==='postgres'?['postgres:','postgresql:']:['mysql:']).includes(url.protocol)
      || !url.hostname || !url.pathname.slice(1)) fail('DATABASE_URL');
    host=url.hostname;
  }
  const tls=String(env.DATABASE_TLS ?? '').trim().toLowerCase();
  if(tls && !['true','false'].includes(tls)) fail('DATABASE_TLS');
  settings.tls=tls?tls==='true':!['localhost','127.0.0.1','[::1]'].includes(host);
  return settings;
}
module.exports={databaseProvider,loadDatabaseSettings};
