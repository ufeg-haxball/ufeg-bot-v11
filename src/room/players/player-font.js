const VALID_FONTS = new Set(["normal", "small"]);

function normalizeFont(value) {
  return VALID_FONTS.has(value) ? value : "normal";
}

function getAnnouncementStyle(font, style = "normal") {
  const weight = String(style).replace(/^small-?/u, "") || "normal";
  // Room-wide policy: legacy callers may still request bold, but announcements
  // use regular weight except explicit rating, POTM, shootout and admin
  // centre-ball announcements and admin chat.
  // Keep independent size/italic preferences intact.
  const base = ["theme-bold", "potm-bold", "rating-bold", "shootout-bold", "center-ball-bold", "admin-chat-bold", "admin-control-bold"].includes(weight) ? "bold" : weight === "italic" ? "italic" : "normal";
  return normalizeFont(font) === "small"
    ? (base === "normal" ? "small" : `small-${base}`)
    : base;
}

// Every announcement, including broadcasts and direct gameplay messages, passes
// through this adapter so font size belongs to the recipient, not the sender.
function createAnnouncementFontSystem({ getSession = () => null } = {}) {
  let detach = null;

  function reset() {
    detach?.();
    detach = null;
  }

  function attach(room) {
    reset();
    if (typeof room?.sendAnnouncement !== "function") return;
    const original = room.sendAnnouncement;
    const wrapped = function (message, targetId, color, style, sound) {
      const sendTo = (id) => original.call(room, message, id, color,
        getAnnouncementStyle(getSession(id)?.font, style), sound);
      if (targetId != null) return sendTo(targetId);
      const players = Array.isArray(room.players) ? room.players : room.getPlayerList?.() ?? [];
      for (const player of players) sendTo(player.id);
    };
    room.sendAnnouncement = wrapped;
    detach = () => {
      if (room.sendAnnouncement === wrapped) room.sendAnnouncement = original;
    };
  }

  return { attach, reset };
}

module.exports = { normalizeFont, getAnnouncementStyle, createAnnouncementFontSystem };
