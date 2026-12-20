const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('room startup uses normal account settings and initializes shared premium', () => {
  let options, lookups = 0;
  const premium = { get() {} }, module = { exports: {} };
  const requireStub = name => {
    if (name.endsWith('/season-best-eleven.config')) return { enabled: true };
    if (name.endsWith('/server.config')) return { loadServerSettings: () => ({}) };
    if (name.endsWith('/room.config')) return { loadRoomSettings: () => ({ token: 'stub' }) };
    if (name.endsWith('/postgres-document.store')) return { async closePostgresDocumentStore() {} };
    if (name.endsWith('/football-room.config')) return class {
      constructor(_api, settings) { options = settings; }
    };
    throw new Error(`Unexpected bootstrap dependency: ${name}`);
  };
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../../src/bootstrap/create-room.js'), 'utf8'),
    { require: requireStub, module, console, setTimeout, clearTimeout });
  module.exports.startRoom({ API: { Room: { create() {} } }, settings: { token: 'stub' },
    sharedPremium: () => { lookups++; return premium; }, processEvents: null });
  assert.equal(lookups, 1);
  assert.equal(options.sharedPremium, premium);
  assert.equal(options.playerAccessConfig, undefined);
  const defaults = require('../../config/room/player-access.config');
  assert.equal(defaults.autoRegister, true);
  assert.equal(defaults.replaceDuplicateAuth, true);
});
