const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadServerSettings } = require('../../config/server.config');
const { loadAnnouncementGroups } = require('../../src/i18n/announcement-catalog');

const base = () => ({ DATABASE_PROVIDER:'supabase', HAXBALL_TOKEN: 'synthetic-room-token', OWNER_AUTH: 'owner-auth',
  SUPABASE_URL: 'https://example.supabase.co', SUPABASE_SECRET_KEY: 'synthetic-key',
  SUPABASE_DB_URL: 'postgresql://postgres.example:dummy@session.example.com/postgres' });

test('default capacity advertises 30 public places with no Premium quota and three admin overflow places', () => {
  const { room } = loadServerSettings({});
  assert.equal(room.maxPlayerCount, 30);
  assert.equal(room.premiumReservedSlots, 0);
  assert.equal(room.adminReservedSlots, 3);
  assert.throws(() => loadServerSettings({ ADMIN_RESERVED_SLOTS: '4' }), /ADMIN_RESERVED_SLOTS/u);
});

test('a fresh recipient can configure the room, owner and all simple preferences without editing code', () => {
  const settings = loadServerSettings({ ...base(), ROOM_NAME: 'My room #1', BOT_NAME: 'My bot',
    ROOM_PUBLIC: 'true', ROOM_PASSWORD: 'private', ROOM_MAX_PLAYERS: '25',
    VIP_RESERVED_SLOTS: '2', ADMIN_RESERVED_SLOTS: '4', ADMIN_AUTHS: 'admin-b,admin-a,owner-auth,admin-b',
    DISCORD_URL: 'discord.gg/example', VIP_INFO_URL: 'https://example.com/vip',
    REPLAY_ENABLED: 'false', MATCH_DURATION_MINUTES: '9',
    MAP_NAME_PREFIX: 'My club', ROOM_COUNTRY: 'GB', ROOM_LATITUDE: '51.5', ROOM_LONGITUDE: '-0.12',
  }, { requirePrivate: true });
  assert.equal(settings.ownerAuth, 'owner-auth');
  assert.deepEqual(settings.adminAuths, ['owner-auth','admin-b','admin-a']);
  assert.equal(settings.room.name, 'My room #1');
  assert.equal(settings.room.token, 'synthetic-room-token');
  assert.equal(settings.room.password, 'private');
  assert.equal(settings.room.showInRoomList, true);
  assert.equal(settings.room.maxPlayerCount + settings.room.adminReservedSlots, 29);
  assert.deepEqual(settings.room.geo, {flag: 'gb', lat: 51.5, lon: -0.12});
  assert.equal(settings.replayEnabled, false);
  assert.equal(settings.matchDurationMinutes, 9);
  assert.equal(settings.mapNamePrefix, 'My club');
  assert.equal(settings.discordUrl, 'https://discord.gg/example');
  assert.equal(settings.room.premiumDiscordUrl, 'https://example.com/vip');
});
test('owner remains explicit when administrator order changes or owner is absent', () => {
  assert.equal(loadServerSettings({ ADMIN_AUTHS: 'admin-a,admin-b' }).ownerAuth, '');
  assert.equal(loadServerSettings({ OWNER_AUTH: 'owner', ADMIN_AUTHS: 'admin-b,admin-a' }).ownerAuth, 'owner');
  assert.throws(() => loadServerSettings({ ...base(), OWNER_AUTH: '' }, {requirePrivate:true}), /OWNER_AUTH/u);
});

test('admin tiers have separate immutable auth lists and retain the complete admin union', () => {
  const settings = loadServerSettings({ OWNER_AUTH: 'owner', MANAGEMENT_AUTHS: 'management,owner,management',
    SENIOR_ADMIN_AUTHS: 'senior,shared', ADMIN_AUTHS: 'regular,shared' });
  assert.equal(settings.ownerAuth, 'owner');
  assert.deepEqual(settings.managementAuths, ['management', 'owner']);
  assert.deepEqual(settings.seniorAdminAuths, ['senior', 'shared']);
  assert.deepEqual(settings.regularAdminAuths, ['regular', 'shared']);
  assert.deepEqual(settings.adminAuths, ['owner', 'management', 'senior', 'shared', 'regular']);
  for (const list of [settings.managementAuths, settings.seniorAdminAuths, settings.regularAdminAuths, settings.adminAuths]) {
    assert.equal(Object.isFrozen(list), true);
  }
});

for (const key of ['OWNER_AUTH', 'MANAGEMENT_AUTHS', 'SENIOR_ADMIN_AUTHS', 'ADMIN_AUTHS']) {
  test(`invalid auths in ${key} are rejected without exposing the auth`, () => {
    const invalid = 'synthetic private auth';
    assert.throws(() => loadServerSettings({ [key]: invalid }), error =>
      error.code === 'invalid_server_configuration' && error.message.includes(key) && !error.message.includes(invalid));
  });
}
test('OWNER_AUTH cannot contain multiple owners', () => {
  assert.throws(() => loadServerSettings({ OWNER_AUTH: 'owner-one,owner-two' }), /OWNER_AUTH/u);
});

test('performance collection is opt-in with validated bounded sampling and logging',()=>{
  const defaults=loadServerSettings({});assert.equal(defaults.performance.enabled,false);
  assert.equal(defaults.performance.sampleSeconds,15);assert.equal(defaults.performance.maxLogBytes,512*1024);
  assert.equal(defaults.syncDiagnosticsEnabled,true);
  const settings=loadServerSettings({PERFORMANCE_MONITOR_ENABLED:'true',PERFORMANCE_SAMPLE_SECONDS:'30',
    PERFORMANCE_LOG_MAX_KB:'128',SYNC_DIAGNOSTICS_ENABLED:'false'});
  assert.deepEqual(settings.performance,{enabled:true,sampleSeconds:30,maxLogBytes:128*1024});
  assert.equal(settings.syncDiagnosticsEnabled,false);
  for(const [key,value] of [['PERFORMANCE_SAMPLE_SECONDS','0'],['PERFORMANCE_LOG_MAX_KB','1'],
    ['PERFORMANCE_MONITOR_ENABLED','invalid'],['SYNC_DIAGNOSTICS_ENABLED','invalid']])
    assert.throws(()=>loadServerSettings({[key]:value}),new RegExp(key));
});
for (const key of ['HAXBALL_TOKEN','SUPABASE_URL','SUPABASE_SECRET_KEY','SUPABASE_DB_URL']) {
  test(`required field ${key} fails before connecting`, () => {
    assert.throws(() => loadServerSettings({...base(),[key]:''},{requirePrivate:true}), new RegExp(key));
  });
}
for (const [key,value] of Object.entries({ ROOM_PUBLIC:'maybe', ROOM_MAX_PLAYERS:'31',
  VIP_RESERVED_SLOTS:'30', ADMIN_RESERVED_SLOTS:'10', ROOM_COUNTRY:'tur', ROOM_LATITUDE:'91',
  ROOM_LONGITUDE:'-181', REPLAY_ENABLED:'invalid',
  MATCH_DURATION_MINUTES:'NaN', DISCORD_URL:'javascript:alert(1)', VIP_INFO_URL:'http://example.com' })) {
  test(`invalid ${key} is rejected without printing the supplied value`, () => {
    assert.throws(() => loadServerSettings({...base(),[key]:value}), error => {
      assert.equal(error.code,'invalid_server_configuration');
      assert.ok(error.message.includes(key));
      return true;
    });
  });
}
test('Vip URL falls back to the configured community; no personal URL is built into defaults', () => {
  assert.equal(loadServerSettings({ DISCORD_URL:'https://example.com/community' }).vipInfoUrl,'https://example.com/community');
  assert.equal(loadServerSettings({ DISCORD_URL:'https://example.com/community',VIP_INFO_URL:'' }).vipInfoUrl,'https://example.com/community');
  const settings=loadServerSettings({});
  assert.equal(settings.discordUrl,''); assert.equal(settings.vipInfoUrl,'');
  assert.equal(settings.room.token,''); assert.deepEqual(settings.adminAuths,[]);
});

function editedCatalog(t, edit) {
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'football-announcements-'));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  fs.cpSync(path.resolve(__dirname,'../../config/announcements'), directory,{recursive:true});
  const file=path.join(directory,'hakem.json'), group=JSON.parse(fs.readFileSync(file,'utf8'));
  edit(group); fs.writeFileSync(file,JSON.stringify(group));
  return directory;
}
test('editing a grouped TR/EN message changes the loaded announcement and retains its explanation', t => {
  const directory=editedCatalog(t,g=>{ g.mesajlar['offside.called'].tr='Ofsayt kararı!'; });
  const loaded=loadAnnouncementGroups(directory);
  assert.equal(loaded.catalogs.tr['offside.called'],'Ofsayt kararı!');
  assert.ok(loaded.entries['offside.called'].neZaman.length>10);
});
test('a removed player placeholder is rejected before a message can be sent', t => {
  const directory=editedCatalog(t,g=>{ g.mesajlar['slide.cooldown'].tr='Biraz bekle.'; });
  assert.throws(()=>loadAnnouncementGroups(directory),/slide.cooldown/u);
});
test('deleting an announcement key is rejected', t => {
  const directory=editedCatalog(t,g=>{ delete g.mesajlar['offside.called']; });
  assert.throws(()=>loadAnnouncementGroups(directory),/Eksik anons anahtarı: offside.called/u);
});
test('a duplicate key in another group is rejected', t => {
  const directory=editedCatalog(t,g=>{ g.mesajlar['community.discord']={neZaman:'test',amac:'test',tr:'{discordUrl}',en:'{discordUrl}'}; });
  assert.throws(()=>loadAnnouncementGroups(directory),/Tekrarlanan anons anahtarı/u);
});
