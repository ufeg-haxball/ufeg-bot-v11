const COLOR = Object.freeze({
  ERROR: 0xe74c3c,
  INFO: 0x3498db,
  SUCCESS: 0x2ecc71,
  WARNING: 0xf1c40f,
  WHITE: 0xffffff,
});

function announce(room, message, playerId = null, options = {}) {
  room?.sendAnnouncement?.(
    String(message),
    playerId,
    options.color ?? COLOR.INFO,
    options.style ?? "bold",
    options.sound ?? 1,
  );
}

function getPlayers(room) {
  if (Array.isArray(room?.players)) return room.players;
  if (typeof room?.getPlayerList === "function") return room.getPlayerList();
  return [];
}

function getTarget(room, rawId) {
  if (!/^\d+$/u.test(String(rawId ?? ""))) return null;
  const id = Number(rawId);
  return Number.isSafeInteger(id) ? room?.getPlayer?.(id) ?? null : null;
}

function requireTarget(context, rawId, usage) {
  const target = getTarget(context.room, rawId);
  if (!target) {
    announce(context.room, translate(context, "player.notFound", { usage }), context.player.id, {
      color: COLOR.ERROR,
    });
  }
  return target;
}

function getContextLanguage(context) {
  return normalizeLanguage(context?.session?.language);
}

function translate(context, key, params = {}) {
  return t(getContextLanguage(context), key, params);
}

function announceLocalizedToAll(context, key, params = {}, options = {}) {
  for (const player of getPlayers(context.room)) {
    const language = normalizeLanguage(context.sessions.get(player.id)?.language);
    announce(context.room, t(language, key, params), player.id, options);
  }
}

module.exports = {
  COLOR,
  announce,
  announceLocalizedToAll,
  getPlayers,
  getTarget,
  getContextLanguage,
  requireTarget,
  translate,
};
const { normalizeLanguage, t } = require("../i18n");
