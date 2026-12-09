const test = require('node:test');
const assert = require('node:assert/strict');
const { createDefaultCommandRegistry } = require('../../src/commands/registry');
const { normalizeCommandName } = require('../../src/commands/command-registry');
const { HELP_CATEGORIES } = require('../../config/help-menu.config');

test('XP progress is entrance-only with no level command or help entry; rank commands remain', () => {
  const registry = createDefaultCommandRegistry();
  const names = ['level', 'seviye', 'xp', 'dp', 'lvl'];
  for (const name of names) assert.equal(registry.find(name), null);
  assert.ok(HELP_CATEGORIES.every(category => category.commands.every(item => !names.includes(item.name))));
  assert.ok(registry.find('rank'));
  assert.ok(registry.find('sp'));
});

test('English and Turkish uppercase commands resolve to their existing handlers', () => {
  const registry = createDefaultCommandRegistry();
  for (const [upper, lower] of [
    ['TIME', 'time'], ['ASSIST', 'assist'], ['POSITION', 'position'],
    ['MEVKİM', 'mevkim'], ['ŞİFREDEĞİŞ', 'şifredeğiş'], ['YARDIM', 'yardim'],
  ]) {
    assert.ok(registry.find(lower), lower);
    assert.equal(registry.find(upper), registry.find(lower), upper);
  }
  assert.equal(normalizeCommandName(' I\u0307DS '), 'ids');
});
