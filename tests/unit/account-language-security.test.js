const test = require('node:test');
const assert = require('node:assert/strict');
const { getInitialLanguage } = require('../../src/i18n');
const { announceGameplay } = require('../../src/i18n/gameplay');

test('first language follows flag and gameplay localization is recipient-specific', () => {
  assert.equal(getInitialLanguage({ flag: 'tr' }), 'tr');
  assert.equal(getInitialLanguage({ flag: 'de' }), 'en');
  const calls = [];
  announceGameplay({ players: [{ id: 1 }, { id: 2 }],
    sendAnnouncement: (...args) => calls.push(args) },
  id => id === 1 ? 'tr' : 'en', 'gameplay.advantage.start');
  assert.deepEqual(calls.map(call => call.slice(0, 2)), [['▶️ Faul avantaja bırakıldı.', 1], ['▶️ Foul: advantage played.', 2]]);
});
