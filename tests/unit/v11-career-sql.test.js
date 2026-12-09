const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {createPostgresDocumentStore}=require('../../src/services/supabase/postgres-document.store');
test('career SQL query parameters cannot become SQL and account results redact unexpected credentials',async()=>{
 const calls=[];
 const pool={on(){},end(){},async query(args){calls.push(args);return {rows:[{total:'1',entries:[{uid:'u',displayName:'Demo',career:{marketValue:100000},value:'100000',rank:'1',password:'private',auth:'private'}]}]};}};
 const store=createPostgresDocumentStore({pool});
 const needle="name'); drop table accounts; --";
 const result=await store.queryMarket({search:needle,mode:'rising',offset:10,limit:10});
 assert.ok(!calls[0].text.includes(needle));assert.equal(calls[0].values[4],needle);
 assert.equal(result.entries[0].password,undefined);assert.equal(result.entries[0].auth,undefined);
 assert.equal(result.entries[0].value,100000);assert.equal(result.total,1);
 await store.close();
});
test('history query binds UID and UTC range and handles provider failures without leaking connection data',async()=>{
 let failure=false;const calls=[];
 const store=createPostgresDocumentStore({pool:{on(){},end(){},async query(args){calls.push(args);if(failure)throw Error('secret host password');return {rows:[{value:{uid:'demo',performance:{playedAt:123}}}]};}}});
 assert.equal((await store.queryCareer({uid:'demo',start:100,end:200}))[0].performance.playedAt,123);
 assert.deepEqual(calls[0].values,['demo',100,200]);failure=true;
 await assert.rejects(store.queryCareer(),error=>error.code==='database_error'&&!error.message.includes('secret'));
 await store.close();
});
test('additive career schema has unique receipts, safe access and no destructive DDL; bundle stays one transaction',()=>{
 const sql=fs.readFileSync('supabase/setup/sql/career-v1.sql','utf8');
 assert.match(sql,/unique index if not exists room_career_uid_match_unique/i);
 assert.match(sql,/enable row level security/i);
 assert.doesNotMatch(sql,/\b(drop table|truncate|delete from)\b/i);
 const bundle=require('../../scripts/build-standalone-sql').buildStandaloneSql();
 assert.equal((bundle.match(/^BEGIN;/gm)||[]).length,1);
 assert.equal((bundle.match(/^COMMIT;/gm)||[]).length,1);
});
