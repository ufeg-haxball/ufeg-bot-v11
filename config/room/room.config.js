const LOCAL_ROOM_SETTINGS = require("./local.config");

function parseBoolean(value, fallback) {
  if (value === undefined || value === null || value === "") return fallback;
  if (typeof value === "boolean") return value;

  const normalized = String(value).trim().toLowerCase();
  if (["true", "1", "yes", "on"].includes(normalized)) return true;
  if (["false", "0", "no", "off"].includes(normalized)) return false;

  throw new Error(`Gecersiz boolean degeri: ${value}`);
}

function parseMaxPlayerCount(value) {
  const count = Number(value);
  if (!Number.isInteger(count) || count < 2 || count > 30) {
    throw new Error(
      "maxPlayerCount 2 ile 30 arasinda bir tam sayi olmalidir.",
    );
  }

  return count;
}

function optionalString(value, fallback = null) {
  const normalized = String(value ?? "").trim();
  return normalized || fallback;
}

function parseGeo(value) {
  if (value == null) return undefined;
  const { lat, lon } = value;
  const flag = String(value.flag ?? '').trim().toLowerCase();
  if (!Number.isFinite(lat) || lat < -90 || lat > 90 ||
      !Number.isFinite(lon) || lon < -180 || lon > 180 ||
      !/^[a-z]{2}$/.test(flag)) {
    throw new Error('Gecersiz geo: lat (-90..90), lon (-180..180) ve iki harfli flag gereklidir.');
  }
  return Object.freeze({ lat, lon, flag });
}

function loadRoomSettings(settings = LOCAL_ROOM_SETTINGS) {
  const token = optionalString(settings.token);

  if (!token) {
    throw new Error(
      "HaxBall tokeni .env dosyasinda eksik (HAXBALL_TOKEN; local.config.js bu alani okur).",
    );
  }

  const geo = parseGeo(settings.geo);
  const maxPlayerCount = parseMaxPlayerCount(settings.maxPlayerCount ?? 30);
  const premiumReservedSlots = Number(settings.premiumReservedSlots ?? 0);
  if (!Number.isInteger(premiumReservedSlots) || premiumReservedSlots < 0
    || premiumReservedSlots >= maxPlayerCount) {
    throw new Error('premiumReservedSlots 0 ile maxPlayerCount - 1 arasinda bir tam sayi olmali.');
  }
  const adminReservedSlots = Number(settings.adminReservedSlots ?? 0);
  if (!Number.isInteger(adminReservedSlots) || adminReservedSlots < 0
    || maxPlayerCount + adminReservedSlots > 33) {
    throw new Error('adminReservedSlots negatif olmayan bir tam sayi olmali; toplam kapasite 33\'u asmamali.');
  }
  return Object.freeze({
    ...(geo ? { geo } : {}),
    name: optionalString(settings.name, "REAL SOCCER"),
    password: optionalString(settings.password),
    showInRoomList: parseBoolean(settings.showInRoomList, false),
    maxPlayerCount,
    premiumReservedSlots,
    adminReservedSlots,
    premiumDiscordUrl: optionalString(settings.premiumDiscordUrl, ''),
    noPlayer: parseBoolean(settings.noPlayer, true),
    token,
    hostName: optionalString(settings.hostName, "SOCCER BOT"),
    hostAvatar: optionalString(settings.hostAvatar),
  });
}

module.exports = {
  LOCAL_ROOM_SETTINGS,
  loadRoomSettings,
};
