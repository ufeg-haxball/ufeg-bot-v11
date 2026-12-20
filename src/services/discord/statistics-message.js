const SECTIONS = Object.freeze([
  { stat: 'rankPoints', title: '🏆 SEZON PUANI', unit: 'puan' },
  { stat: 'playerOfTheMatch', title: '⭐ MAÇIN YILDIZI', unit: 'kez' },
  { stat: 'goals', title: '⚽ GOL', unit: 'gol' },
  { stat: 'assists', title: '🎯 ASİST', unit: 'asist' },
  { stat: 'saves', title: '🧤 KURTARIŞ', unit: 'kurtarış' },
  { stat: 'cleanSheets', title: '🚫 CLEAN SHEET', unit: 'C.S.' },
  { stat: 'tackles', title: '🛡️ TOP ÇALMA', unit: 'T.Ç.' },
]);
const clean = value => String(value ?? '').replace(/[\u0000-\u001f\u007f]/gu, ' ');
const escape = value => clean(value).replace(/[\\`*_{}\[\]()<>|~]/gu, '\\$&');
const cut = (value, length) => Array.from(clean(value)).slice(0, length).join('');
const number = new Intl.NumberFormat('tr-TR');
const date = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Istanbul', day: '2-digit',
  month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

async function readStatisticsLeaderboards(repository) {
  if (typeof repository?.getStatLeaderboards === 'function') {
    return repository.getStatLeaderboards(SECTIONS.map(({ stat }) => stat), { limit: 5 });
  }
  if (typeof repository?.getStatLeaderboard !== 'function') throw new Error('statistics_repository_missing');
  // The repository shares one accountIndex read/cache across these requests.
  const results = await Promise.all(SECTIONS.map(async ({ stat }) =>
    [stat, await repository.getStatLeaderboard(stat, { limit: 5 })]));
  return Object.fromEntries(results);
}

function buildStatisticsMessage(leaderboards, { roomName = 'REAL SOCCER', updatedAt = Date.now() } = {}) {
  const fields = SECTIONS.map(({ stat, title, unit }) => {
    const entries = leaderboards?.[stat]?.entries;
    if (!Array.isArray(entries)) throw new Error('discord_statistics_invalid_snapshot');
    const lines = entries.slice(0, 5).map((entry, index) => {
      const rank = Number.isSafeInteger(entry.rank) && entry.rank > 0 ? entry.rank : index + 1;
      const value = Number(entry.value);
      if (!Number.isFinite(value) || value < 0) throw new Error('discord_statistics_invalid_value');
      const medal = ({ 1: ' 🥇', 2: ' 🥈', 3: ' 🥉' })[rank] ?? '';
      return `\`${rank}.\` ${escape(cut(entry.displayName || 'Oyuncu', 48))} (${number.format(value)} ${unit})${medal}`;
    });
    return { name: title, value: lines.length ? lines.join('\n') : 'Henüz kayıt yok.', inline: false };
  });
  return { allowed_mentions: { parse: [] }, embeds: [{
    title: `${cut(roomName, 120).toLocaleUpperCase('tr-TR')} İSTATİSTİKLERİ`, color: 0x808080,
    fields, footer: { text: `Son güncelleme: ${date.format(new Date(updatedAt)).replace(',', '')} · Türkiye saati` },
  }] };
}

module.exports = { SECTIONS, readStatisticsLeaderboards, buildStatisticsMessage };
