const clock = new Intl.DateTimeFormat('tr-TR', { timeZone: 'Europe/Istanbul',
  day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
  second: '2-digit', hourCycle: 'h23' });
const clean = value => String(value ?? '').replace(/[\u0000-\u001f\u007f]/gu, ' ');
const escape = value => clean(value).replace(/[\\`*_{}\[\]()<>|~]/gu, '\\$&');
const cut = (value, length) => Array.from(value).slice(0, length).join('');

function formatChatLines({ name, playerId, message, scope = 'general', teamId = 0, at = Date.now(), roomName = '' }) {
  const team = ({ 0: 'Seyirci', 1: 'Kırmızı', 2: 'Mavi' })[teamId] ?? 'Seyirci';
  const label = scope === 'team' ? `TAKIM / ${team}` : 'GENEL';
  const prefix = `\`${clock.format(new Date(at))} TR\` **[${label}] ${escape(cut(name, 80))} (#${playerId})** ❯ `;
  const room = roomName ? `**${escape(cut(roomName, 80))}**\n` : '';
  // Split by Unicode characters, before escaping, so emoji and backslashes
  // cannot be broken by Discord's 2000-character message limit.
  const characters = Array.from(clean(message));
  const lines = [];
  for (let offset = 0; offset < characters.length; offset += 600) {
    lines.push(room + prefix + escape(characters.slice(offset, offset + 600).join('')));
  }
  return lines;
}

function batchChatLines(lines) {
  const messages = [];
  let content = '';
  for (const line of lines) {
    if (content && content.length + line.length + 1 > 1950) {
      messages.push({ content }); content = '';
    }
    content += (content ? '\n' : '') + line;
  }
  if (content) messages.push({ content });
  return messages;
}

module.exports = { formatChatLines, batchChatLines };
