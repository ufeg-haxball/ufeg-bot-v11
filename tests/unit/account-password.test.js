const assert = require('node:assert/strict');
const test = require('node:test');
const createAccountCommands = require('../../src/commands/handlers/account.commands');
const { isValidPassword } = require('../../src/room/players/password-policy');
const { createDefaultCommandRegistry } = require('../../src/commands/registry');
const identity = { uid: 'uid-test', playerAuth: 'auth-test' };
const profile = { password: 'test-only-private-copy' };

test("password format follows the registration limits", () => {
  for (const value of ["short", "has space123", "newline\npass", "trailing-newline\n", "x".repeat(65), null]) {
    assert.equal(isValidPassword(value), false);
  }
  assert.equal(isValidPassword("x".repeat(8)), true);
  assert.equal(isValidPassword("x".repeat(64)), true);
});

test("Turkish and English password commands resolve to the same handlers", () => {
  const registry = createDefaultCommandRegistry();
  assert.equal(registry.find("şifredeğiş"), registry.find("changepassword"));
  assert.equal(registry.find("sifredegis"), registry.find("changepassword"));
  assert.equal(registry.find("şifremiunuttum"), registry.find("forgotpassword"));
});

test("invalid new passwords produce private guidance without reaching database", async () => {
  const session = { uid: identity.uid, login: true, language: "tr" };
  const announcements = [];
  const command = createAccountCommands().find((entry) => entry.name === "changepassword");
  await command.execute({
    session, player: { id: 75 }, sessions: new Map([[75, session]]), args: ["short"],
    room: { sendAnnouncement: (...args) => announcements.push(args) },
    accountRepository: { changePassword: () => assert.fail("Invalid password reached database") },
  });
  assert.equal(announcements.length, 1);
  assert.equal(announcements[0][1], 75);
  assert.match(announcements[0][0], /8–64/u);
});

test("recovery replies privately and discards results after the requesting session leaves", async () => {
  const session = { uid: identity.uid, auth: identity.playerAuth, normalizedName: "demo", login: true, language: "tr" };
  const sessions = new Map([[75, session]]);
  const announcements = [];
  const context = {
    player: { id: 75 }, session, sessions, args: [],
    room: { sendAnnouncement: (...args) => announcements.push(args) },
    accountRepository: { getSavedPassword: async () => profile.password },
  };
  const command = createAccountCommands().find((entry) => entry.name === "forgotpassword");
  await command.execute(context);
  assert.equal(announcements.length, 1);
  assert.equal(announcements[0][1], 75);
  assert.ok(announcements[0][0].includes(profile.password));
  context.accountRepository.getSavedPassword = async () => {
    sessions.set(75, { ...session });
    return profile.password;
  };
  await command.execute(context);
  assert.equal(announcements.length, 1);
});
