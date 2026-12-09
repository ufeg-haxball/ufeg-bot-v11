const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { inflateRawSync } = require('node:zlib');
const { collectFiles, createPackage, zip, crc32 } = require('../../scripts/package-project');

function copyReleaseFiles(t) {
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'football-release-'));
  t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
  for(const name of collectFiles()) {
    const file=path.join(base,name); fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.copyFileSync(path.resolve(__dirname,'../..',name),file);
  }
  return base;
}

test('release allowlist contains the complete startup and SQL tools but no private or historical directories', () => {
  const files=collectFiles();
  for (const name of ['.env.example','src/bootstrap/create-room.js','config/server.config.js',
    'supabase/setup/sql/standalone.sql','supabase/setup/certs/prod-ca-2021.crt','scripts/setup-database.js',
    'scripts/package-project.js','scripts/database.js','database/README.md',
    'database/compose.test.yml','src/services/database/drivers/sqlite.worker.js',
    'src/services/database/drivers/json.worker.js','json/README.md','postgresql/README.md',
    'mysql/README.md','sqlite/README.md','mongodb/README.md']) assert.ok(files.includes(name),name);
  assert.ok(files.includes('database/SEASON-BEST-ELEVEN.txt'));
  for(const name of files.filter(name => name !== 'database/SEASON-BEST-ELEVEN.txt')) assert.doesNotMatch(name,/^(\.env$|\.git\/|data\/|logs\/|recordings\/|secrets\/|node_modules\/|dist\/|docs\/)|\.(?:txt|hbr2?)$|anons-degisim|proje-tum-bilgiler/u);
});
test('ZIP headers, Unicode filenames, CRC and compressed data round-trip through the standard format', () => {
  const data=Buffer.from('Türkçe metin ⚽'), name='config/announcements/örnek.json';
  const bytes=zip([{name,data}]);
  assert.equal(bytes.readUInt32LE(),0x04034b50);
  assert.equal(bytes.readUInt16LE(6),0x800);
  assert.equal(bytes.readUInt16LE(8),8);
  const length=bytes.readUInt16LE(26), size=bytes.readUInt32LE(18);
  assert.equal(bytes.subarray(30,30+length).toString(),'ufeg-bot/'+name);
  const inflated=inflateRawSync(bytes.subarray(30+length,30+length+size));
  assert.deepEqual(inflated,data); assert.equal(bytes.readUInt32LE(14),crc32(data));
  const central=30+length+size;
  assert.equal(bytes.readUInt32LE(central),0x02014b50);
  assert.equal(bytes.readUInt32LE(central+16),crc32(data));
  assert.equal(bytes.readUInt32LE(central+42),0);
  assert.equal(bytes.readUInt32LE(bytes.length-22),0x06054b50);
});
test('packaging refuses a private value accidentally copied into an allowed source file', t => {
  const base=copyReleaseFiles(t);
  const secret='synthetic-private-secret-for-release';
  fs.writeFileSync(path.join(base,'.env'),'SUPABASE_SECRET_KEY='+secret);
  fs.appendFileSync(path.join(base,'config/server.config.js'),'\n// '+secret);
  assert.throws(()=>createPackage(base),/package_private_value_detected: config\/server.config.js/u);
  assert.equal(fs.existsSync(path.join(base,'dist/ufeg-bot.zip')),false);
});

test('packaging rejects a live JSON database even if it was placed inside an allowed source directory',t=>{
  const base=copyReleaseFiles(t);
  fs.writeFileSync(path.join(base,'config/players.json'),JSON.stringify({format:'ufeg-json',version:1,records:{}}));
  assert.throws(()=>createPackage(base),/package_runtime_data_detected: config\/players.json/u);
  assert.equal(fs.existsSync(path.join(base,'dist/ufeg-bot.zip')),false);
});

for (const [key, value, copied] of [
  ['MANAGEMENT_AUTHS', 'management-private-one,management-private-two', 'management-private-two'],
  ['SENIOR_ADMIN_AUTHS', 'senior-private-one,senior-private-two', 'senior-private-two'],
  ['DISCORD_URL', 'https://discord.gg/private-release-invite', 'https://discord.gg/private-release-invite'],
  ['DISCORD_CHAT_CHANNEL_ID', '123456789012345678', '123456789012345678'],
  ['SUPABASE_DB_URL', 'postgresql://postgres.example:private%40release%21@db.example.test/postgres', 'private@release!'],
  ['SUPABASE_URL', 'https://abcdefghijklmnopqrst.supabase.co', 'abcdefghijklmnopqrst'],
  ['DATABASE_URL', 'mysql://user:private%40native%21@db.example.test/ufeg', 'private@native!'],
  ['DATABASE_ENCRYPTION_KEY', '23'.repeat(32), '23'.repeat(32)],
]) test(`packaging rejects leaked ${key} values and connection fragments`, t => {
  const base = copyReleaseFiles(t);
  fs.writeFileSync(path.join(base, '.env'), `${key}=${value}`);
  fs.appendFileSync(path.join(base, 'config/server.config.js'), '\n// ' + copied);
  assert.throws(() => createPackage(base), /package_private_value_detected: config\/server.config.js/u);
  assert.equal(fs.existsSync(path.join(base, 'dist/ufeg-bot.zip')), false);
});

test('a clean source package builds without local credentials or generated TXT guides', t => {
  const base=copyReleaseFiles(t);
  assert.equal(fs.existsSync(path.join(base,'.env')),false);
  const {output,count}=createPackage(base);
  assert.equal(count,collectFiles(base).length);
  assert.ok(fs.statSync(output).size>0);
  assert.equal(fs.existsSync(path.join(base,'ANONSLAR.txt')),false);
  assert.equal(fs.existsSync(path.join(base,'DISCORD-KURULUM.txt')),false);
  const template=require('dotenv').parse(fs.readFileSync(path.join(base,'.env.example')));
  assert.equal(template.DATABASE_PROVIDER,'json');
  for(const key of ['HAXBALL_TOKEN','OWNER_AUTH','ADMIN_AUTHS','MANAGEMENT_AUTHS','SENIOR_ADMIN_AUTHS','ROOM_PASSWORD',
    'SUPABASE_URL','SUPABASE_SECRET_KEY','SUPABASE_DB_URL','DATABASE_URL','DATABASE_ENCRYPTION_KEY','DISCORD_URL','VIP_INFO_URL',
    'DISCORD_BOT_TOKEN','DISCORD_MATCH_CHANNEL_ID','DISCORD_CHAT_CHANNEL_ID',
    'DISCORD_BAN_CHANNEL_ID','DISCORD_STATS_CHANNEL_ID']) assert.equal(template[key],'',key);
});
