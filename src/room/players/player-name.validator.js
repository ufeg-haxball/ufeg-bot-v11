const { validateNickname } = require('../../services/supabase/shared-account.service');
function normalizePlayerName(name) {
  return String(name ?? "").normalize('NFKC').trim().replace(/ +/gu, " ");
}

function createPlayerNameKey(name) {
  return normalizePlayerName(name).toLocaleLowerCase("tr-TR");
}

function validatePlayerName(name) {
  try { return { valid: true, ...validateNickname(name) }; }
  catch (error) { return { valid: false, reason: error.code === 'nickname_too_short' ? 'length'
    : error.code === 'invalid_nickname' ? 'invalid_type' : 'deceptive_character' }; }
}

module.exports = {
  createPlayerNameKey,
  normalizePlayerName,
  validatePlayerName,
};
