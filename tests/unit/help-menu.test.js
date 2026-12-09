const test = require('node:test');
const assert = require('node:assert/strict');
const { openHelpMenu } = require('../../src/commands/help-menu');

for (const language of ['tr', 'en']) test(`${language} help presents six categories in a blue panel with three aligned rows`, () => {
  const announcements = [];
  const session = { name: 'Demo', language };
  openHelpMenu({ session, player: { id: 7, name: 'Demo' },
    room: { sendAnnouncement: (...args) => announcements.push(args) } });
  assert.equal(announcements.length, 1);
  const [message, target, color, style] = announcements[0];
  assert.equal(target, 7); assert.equal(color, 0x3498db); assert.equal(style, 'normal');
  assert.equal(session.helpMenuActive, true);
  const lines = message.split('\n');
  assert.equal(lines.length, 6);
  assert.match(lines[0], /^─+$/u);
  assert.equal(lines[0], lines.at(-1));
  assert.ok(lines[1].startsWith('📖 @Demo,'));
  assert.match(lines[2], /^\[1\] .+\s+\[4\] .+$/u);
  assert.match(lines[3], /^\[2\] .+\s+\[5\] .+$/u);
  assert.match(lines[4], /^\[3\] .+\s+\[6\] .+$/u);
  assert.doesNotMatch(message, /\t/u);
});
