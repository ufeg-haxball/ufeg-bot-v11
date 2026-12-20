const path = require('node:path');
const safe = value => Array.from(String(value ?? '').replace(/[\r\n\t]/gu, ' ')
  .replace(/`/gu, "'")).slice(0, 80).join('');
const block = text => `\`\`\`\n${text}\n\`\`\``;
const time = seconds => {
  const value = Math.max(0, Math.floor(Number(seconds) || 0));
  return `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;
};
function chunks(lines, limit = 1000) {
  const result = [];
  let text = '';
  for (const line of lines) {
    if (text && text.length + line.length + 1 > limit) { result.push(text); text = ''; }
    text += (text ? '\n' : '') + line;
  }
  if (text) result.push(text);
  return result;
}
function goalLine(goal) {
  const detail = goal.ownGoal ? ' (kk)'
    : `${goal.assistName ? ` (${safe(goal.assistName)})` : ''}${goal.penalty ? ' (pen)' : ''}`;
  return `${goal.teamId === 1 ? '🔴' : '🔵'} ${time(goal.seconds)} ⚽ ${safe(goal.scorerName)}${detail}`;
}
const size = embed => (embed.title?.length || 0) + (embed.description?.length || 0)
  + (embed.footer?.text?.length || 0) + embed.fields.reduce((sum, field) => sum + field.name.length + field.value.length, 0);

// Ready-to-send REST payloads, without a webhook/token/network dependency.
// https://docs.discord.com/developers/resources/message#embed-limits
function buildMatchResultMessage(report, replayFile) {
  const kickoff = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Istanbul',
    day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(new Date(report.startedAt)).replace(',', '');
  const description = `🔴 **${report.score.red} - ${report.score.blue}** 🔵`
    + (report.shootoutScore ? `\n**( PEN ${report.shootoutScore.red} - ${report.shootoutScore.blue} )**` : '');
  const base = () => ({ title: 'MAÇ SONUCU', description,
    color: report.winningTeamId === 1 ? 0xe03131 : report.winningTeamId === 2 ? 0x315de0 : 0x808080,
    fields: [], footer: { text: `Başlangıç: ${kickoff}` } });
  const fields = [];
  for (const [key, label] of [['red', 'EV SAHİBİ'], ['blue', 'DEPLASMAN']]) {
    for (const [index, text] of chunks((report.teams[key] ?? []).map(player => safe(player.name))).entries()) {
      fields.push({ name: label + (index ? ' (devam)' : ''), value: block(text), inline: true });
    }
    if (!report.teams[key]?.length) fields.push({ name: label, value: block('—'), inline: true });
  }
  for (const [index, text] of chunks(report.goals.length ? report.goals.map(goalLine) : ['Gol yok.']).entries()) {
    fields.push({ name: index ? 'GOLLER (devam)' : 'GOLLER', value: block(text), inline: false });
  }
  const messages = [];
  let embed = base();
  for (const field of fields) {
    if (embed.fields.length === 25 || size(embed) + field.name.length + field.value.length > 5800) {
      messages.push({ embeds: [embed], allowed_mentions: { parse: [] } }); embed = base();
    }
    embed.fields.push(field);
  }
  messages.push({ embeds: [embed], allowed_mentions: { parse: [] } });
  const filename = path.basename(replayFile);
  messages[0].attachments = [{ id: 0, filename }];
  return { schemaVersion: 1, replayFile: filename, match: report, discord: { messages } };
}

module.exports = { buildMatchResultMessage, goalLine };
