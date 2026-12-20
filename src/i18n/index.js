const catalogs = {
  tr: require("./locales/tr"),
  en: require("./locales/en"),
};
const server = require('../../config/server.config').loadServerSettings();
const { formatKey } = require('./message-theme');
const community = { discordUrl: server.discordUrl, vipInfoUrl: server.vipInfoUrl };

const DEFAULT_LANGUAGE = "en";

function isLanguage(language) {
  return Object.hasOwn(catalogs, language);
}

function normalizeLanguage(language) {
  return isLanguage(language) ? language : DEFAULT_LANGUAGE;
}

function getInitialLanguage(player) {
  return String(player?.flag ?? "").toLocaleLowerCase("en-US") === "tr"
    ? "tr"
    : DEFAULT_LANGUAGE;
}

function t(language, key, params = {}) {
  const selectedLanguage = normalizeLanguage(language);
  const themed = formatKey(selectedLanguage, key, params);
  if (themed) return themed.text;
  const template = catalogs[selectedLanguage][key] ?? catalogs.tr[key];
  if (template == null) throw new Error(`Eksik çeviri: ${key}`);

  const missingLink = catalogs[selectedLanguage]['community.unconfigured'];
  const values = { discordUrl: community.discordUrl || missingLink,
    vipInfoUrl: community.vipInfoUrl || missingLink, ...params };
  return template.replace(/\{(\w+)\}/gu, (placeholder, name) =>
    Object.hasOwn(values, name) ? String(values[name]) : placeholder,
  );
}

function formatNumber(value, language) {
  return new Intl.NumberFormat(normalizeLanguage(language)).format(
    Number(value) || 0,
  );
}

module.exports = {
  DEFAULT_LANGUAGE,
  formatNumber,
  getInitialLanguage,
  isLanguage,
  normalizeLanguage,
  t,
};
