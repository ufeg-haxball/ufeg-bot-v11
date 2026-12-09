const fs = require('node:fs');
const path = require('node:path');
const contract = require('./announcement-contract.json');

const defaultDirectory = path.resolve(__dirname, '../../config/announcements');
function invalid(message) {
  return Object.assign(new Error(message), { code: 'invalid_announcement_configuration' });
}
function placeholders(value) {
  return [...new Set([...value.matchAll(/\{(\w+)\}/gu)].map(match => match[1]))].sort();
}
function loadAnnouncementGroups(directory = defaultDirectory) {
  const catalogs = { tr: {}, en: {} }, entries = {}, groups = [];
  for (const name of fs.readdirSync(directory).filter(file => file.endsWith('.json')).sort()) {
    let group;
    try { group = JSON.parse(fs.readFileSync(path.join(directory, name), 'utf8')); }
    catch { throw invalid(`Anons dosyası okunamadı: config/announcements/${name}`); }
    if (!group || typeof group.grup !== 'string' || !group.mesajlar || typeof group.mesajlar !== 'object') {
      throw invalid(`Anons grubu geçersiz: ${name}`);
    }
    groups.push({ file: name, ...group });
    for (const [key, entry] of Object.entries(group.mesajlar)) {
      if (Object.hasOwn(entries, key)) throw invalid(`Tekrarlanan anons anahtarı: ${key}`);
      if (!Object.hasOwn(contract, key)) throw invalid(`Bilinmeyen anons anahtarı: ${key}`);
      if (!entry || typeof entry.neZaman !== 'string' || !entry.neZaman.trim()
        || typeof entry.amac !== 'string' || !entry.amac.trim()) throw invalid(`Anons açıklaması eksik: ${key}`);
      for (const language of ['tr', 'en']) {
        if (typeof entry[language] !== 'string' || !entry[language].trim()) throw invalid(`Anons metni eksik: ${language}:${key}`);
        if (JSON.stringify(placeholders(entry[language])) !== JSON.stringify(contract[key])) {
          throw invalid(`Anons yer tutucuları korunmalı: ${language}:${key} (${contract[key].join(', ')})`);
        }
        catalogs[language][key] = entry[language];
      }
      entries[key] = Object.freeze({ ...entry, file: name });
    }
  }
  for (const key of Object.keys(contract)) if (!Object.hasOwn(entries, key)) throw invalid(`Eksik anons anahtarı: ${key}`);
  return { catalogs: { tr: Object.freeze(catalogs.tr), en: Object.freeze(catalogs.en) },
    entries: Object.freeze(entries), groups };
}
const current = loadAnnouncementGroups();
module.exports = { ...current, loadAnnouncementGroups, placeholders };
