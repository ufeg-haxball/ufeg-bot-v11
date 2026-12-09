const test = require('node:test');
const assert = require('node:assert/strict');
const { createFullFlowRoom } = require('../fixtures/full-flow-room');

test('native emoji/symbol joins preserve the original account name separately from the visible ID prefix', async t => {
  const f = createFullFlowRoom(); t.after(() => f.close());
  const names = ['[Demo]-⚽', 'Demo👨‍👩‍👧‍👦', 'Demo./#[]$%'];
  for (const [index, name] of names.entries()) {
    const id = index + 1, auth = `nick-auth-${id}`, conn = `nick-conn-${id}`;
    const [[visible]] = f.config.modifyPlayerDataBefore(id, name, 'tr', null, conn, auth);
    f.sandbox.playerJoin(id, visible, 'tr', null, conn, auth);
    await f.settle();
    assert.equal(f.config.playerSessions.get(id)?.name, name);
    assert.equal(f.room.getPlayer(id).name, `[${id}] ${name}`);
    f.chat(id, '!kayıt Deneme123'); await f.settle();
    assert.equal(f.config.playerSessions.get(id).login, true);
    assert.equal(f.config.playerSessions.get(id).normalizedName, name.toLocaleLowerCase('tr-TR'));
    f.chat(id, 'merhaba'); await f.settle();
    assert.ok(f.messages.some(message => message.text.includes(`${name} ❯ merhaba`)));
    await f.advance(1001);
  }
  assert.deepEqual(f.errors, []);
});
