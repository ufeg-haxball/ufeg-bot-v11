const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function fixture({installed=true, mismatch=false, failMigration=false}={}) {
  const calls=[];
  const client={async connect(){}, async end(){calls.push('closed');}, async query(sql){
    calls.push(sql);
    if (sql.includes('AS present')) return {rows:[{present:installed}]};
    if (failMigration && sql.includes('require_current_auth')) throw Object.assign(new Error('sql failure'),{code:'test_sql_failure'});
    return {rows:[]};
  }};
  const module={exports:{}};
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname,'../../scripts/setup-database.js'),'utf8'), {
    module,__dirname:path.resolve(__dirname,'../../scripts'),console:{log(){}},setTimeout,
    require(name){
      if(name.endsWith('server.config')) return {};
      if(name==='node:fs') return {...fs,writeFileSync(){calls.push('bundle_written');}};
      if(name==='node:path') return path;
      if(name==='pg') return {Client:function(){return client;}};
      if(name.endsWith('postgres-document.store')) return {poolOptions:()=>({})};
      if(name.endsWith('standalone-database')) return {
        connectionSettings:()=>({}),apiRequest:async()=>({}),
        checkStandaloneDatabase:async options=>{
          calls.push(options.requireAuthIdentity===false?'precheck':'postcheck');
          if(mismatch) throw Object.assign(new Error('project mismatch'),{code:'supabase_project_mismatch'});
        },
      };
      if(name==='./build-standalone-sql') return {buildStandaloneSql:()=> 'NEW_EMPTY_DATABASE_BUNDLE'};
      throw new Error(name);
    },
  });
  return {main:module.exports.main,calls};
}

test('existing setup checks project first and transactionally installs only the auth extension', async()=>{
  const f=fixture(); await f.main();
  const sql=f.calls.find(value=>value.includes('require_current_auth'));
  assert.ok(sql);
  assert.ok(f.calls.indexOf('precheck')<f.calls.indexOf('BEGIN'));
  assert.ok(f.calls.indexOf('COMMIT')<f.calls.indexOf('postcheck'));
  assert.ok(!f.calls.includes('NEW_EMPTY_DATABASE_BUNDLE'));
  assert.ok(!/DROP|DELETE FROM|TRUNCATE|CREATE TABLE|hb_password_begin/u.test(sql));
  assert.equal(f.calls.at(-1),'closed');
});

test('migration errors roll back and mismatched databases are never changed',async()=>{
  const f=fixture({failMigration:true});
  await assert.rejects(f.main(),{code:'test_sql_failure'});
  assert.ok(f.calls.includes('ROLLBACK'));assert.ok(!f.calls.includes('COMMIT'));
  const wrong=fixture({mismatch:true});
  await assert.rejects(wrong.main(),{code:'supabase_project_mismatch'});
  assert.ok(!wrong.calls.includes('BEGIN'));
  assert.ok(!wrong.calls.some(value=>value.includes('require_current_auth')));
});

test('empty setup keeps the complete installation path',async()=>{
  const f=fixture({installed:false});await f.main();
  assert.ok(f.calls.includes('NEW_EMPTY_DATABASE_BUNDLE'));
  assert.ok(f.calls.includes('bundle_written'));
  assert.ok(f.calls.includes('postcheck'));
});
