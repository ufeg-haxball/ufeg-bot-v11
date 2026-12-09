const { loadAnnouncementGroups } = require('../src/i18n/announcement-catalog');

function checkAnnouncements() {
  const { entries, groups } = loadAnnouncementGroups();
  console.log(`Anons kontrolü: OK (${groups.length} grup, ${Object.keys(entries).length} anahtar).`);
}
if (require.main === module) {
  try {
    checkAnnouncements();
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
module.exports = { checkAnnouncements };
