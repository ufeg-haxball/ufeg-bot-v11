module.exports = Object.freeze({
  // This room owns its UID/account data; !register adds nickname protection.
  autoRegister: true,
  // Legacy injected repositories only; normal automatic accounts need no reminder.
  registrationReminderMs: 15_000,
  // A verified newer login replaces older connections sharing the same auth.
  // An occupied nickname with a different auth is rejected on arrival.
  replaceDuplicateAuth: true,
});
