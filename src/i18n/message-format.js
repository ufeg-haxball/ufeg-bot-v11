'use strict';
const theme = require('../../config/message-theme.json');
const validInt = n => Number.isSafeInteger(n) && n >= 0;
const line = s => typeof s === 'string' && s.trim().length > 0 && !/[\r\n\u2028\u2029]/u.test(s);
const lookup = (o, k) => Object.hasOwn(o, k) ? o[k] : null;
function shortName(value, max) {
  const chars = Array.from(value);
  return chars.length > max ? chars.slice(0, max).join('') + '...' : value;
}
// Missing data and unknown labels fall back to the existing V11 presentation.
function format(type, a = {}) {
  if (!a || typeof a !== 'object') return null;
  const label = type === 'chat' && typeof a.label === 'string' &&
    a.label.normalize('NFC').toLocaleLowerCase('tr-TR') === theme.highestRank.toLocaleLowerCase('tr-TR')
    ? theme.highestRank : a.label;
  const spec = type === 'adminChat' ? theme.adminChat
    : type === 'chat' ? lookup(theme.labels, label) : lookup(theme.events, type);
  if (!spec) return null;
  let text, color = spec.color;
  if (type === 'chat' || type === 'adminChat') {
    if (!line(label)) return null;
    if (!validInt(a.level) || !line(a.name) || !line(a.message)) return null;
    const sep = ' '.repeat(spec.before) + '▪' + ' '.repeat(spec.after);
    const displayLabel = a.language === 'en' ? spec.labelEN ?? label : label;
    text = '[SV. ' + a.level + '] ' + displayLabel + sep + a.name + ': ' + a.message;
  } else {
    const team = lookup(theme.teams, a.team);
    if ((spec.template.includes('{team') || spec.template.includes('{icon}') || type === 'goal') && !team) return null;
    const data = { ...a, ...team };
    if (type === 'goal') {
      if (!line(a.scorer) || !validInt(a.red) || !validInt(a.blue)) return null;
      if (a.assist != null && a.assist !== '' && !line(a.assist)) return null;
      color = color[a.team];
      data.scorer = a.unknownScorer ? a.scorer : shortName(a.scorer, 10);
      if (a.ownGoal) data.scorer += a.language === 'en' ? ' (og)' : ' (kk)';
      data.assistPart = !a.ownGoal && a.assist ? '   (' + shortName(a.assist, 9) + ')' : '';
      if (a.penalty && !a.ownGoal) data.assistPart += ' (pen)';
    }
    if (type === 'yellow' && !line(a.name)) return null;
    if (type === 'leadEnd' && a.lead !== 3) return null;
    if (type === 'banVote') {
      if (!line(a.name) || !validInt(a.id) || !line(a.remaining) ||
          !validInt(a.percent) || a.percent > 100 ||
          !validInt(a.filled) || a.filled > 16) return null;
      data.bar = '▰'.repeat(a.filled) + '▱'.repeat(16 - a.filled);
    }
    const template = a.language === 'en' ? spec.templateEN ?? spec.template : spec.template;
    text = template.replace(/\{(\w+)\}/gu, (_, key) => String(data[key]));
  }
  return {text, color: parseInt(color.slice(1), 16), style: spec.style, sound: spec.sound};
}
// Headless Host ve node-haxball Room farklı parametre sıraları kullanır.
// Hedefi çağıran kod açıkça belirler. null yalnız odanın tamamı için kullanılır.
function send(room, api, type, args, targetId) {
  if (targetId !== null && !validInt(targetId)) return false;
  const msg = format(type, args);
  if (!msg) return false;
  const {text, color, style, sound} = msg;
  if (api === 'headless') room.sendAnnouncement(text, targetId, color, style, sound);
  else if (api === 'node-haxball') room.sendAnnouncement(text, color, style === 'bold' ? 1 : 0, sound, targetId);
  else return false;
  return true;
}
module.exports = { format, send };
