const { sendTranslated } = require('./message-theme');

// Translate by stable keys for each recipient, never by matching visible prose.
// Player chat and already-formatted panels do not pass through this helper.
function announceGameplay(room, getLanguage, key, params = {}, id = null,
  color = 0xffcc55, style = 'bold', sound = 1) {
  const recipients = id == null ? (room?.players ?? room?.getPlayerList?.() ?? []) : [{ id }];
  for (const player of recipients) sendTranslated(room, getLanguage(player.id), key,
    params, player.id, { color, style: 'normal', sound });
}

module.exports = { announceGameplay };
