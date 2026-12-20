// Arial bold 14px advances measured in Chromium (the HaxBall chat font).
// padEnd counts characters, so proportional letters/emojis would shift columns.
// These relative widths also scale with the recipient's small-font preference.
const upper = [10.110, 10.110, 10.110, 10.110, 9.338, 8.552, 10.890, 10.110, 3.890,
  7.786, 10.110, 8.552, 11.662, 10.110, 10.890, 9.338, 10.890, 10.110, 9.338,
  8.552, 10.110, 9.338, 13.214, 9.338, 9.338, 8.552];
const lower = [7.786, 8.552, 7.786, 8.552, 7.786, 4.662, 8.552, 8.552, 3.890,
  3.890, 7.786, 3.890, 12.448, 8.552, 8.552, 8.552, 8.552, 5.448, 7.786,
  4.662, 8.552, 7.786, 10.890, 7.786, 7.786, 7];
// Regular Arial is used by the help menu; rank cards keep the bold metrics.
const regularUpper = [9.338, 9.338, 10.110, 10.110, 9.338, 8.552, 10.890, 10.110,
  3.890, 7, 9.338, 7.786, 11.662, 10.110, 10.890, 9.338, 10.890, 10.110,
  9.338, 8.552, 10.110, 9.338, 13.214, 9.338, 9.338, 8.552];
const regularLower = [7.786, 7.786, 7, 7.786, 7.786, 3.890, 7.786, 7.786,
  3.110, 3.110, 7, 3.110, 11.662, 7.786, 7.786, 7.786, 7.786, 4.662,
  7, 3.890, 7.786, 7, 10.110, 7, 7, 7];
const widths = { ' ': 3.890, '\u00a0': 3.890, '\u200a': 1.169,
  ':': 4.662, '.': 3.890, ',': 3.890, '/': 3.890, '-': 4.662, '%': 12.448,
  '(': 4.662, ')': 4.662, '…': 14, '━': 14, '─': 9.919, '▰': 13.863, '▱': 13.863,
  '🎽': 15.292, '📈': 18.245, '📍': 11.361, '👤': 16.276, '🏆': 18.245,
  '🔻': 19.223, '⚽': 19.223, '🎯': 19.223, '🛡': 14, '✋🏽': 15.784,
  '🚫': 19.223, '⭐': 19.223 };
const segmenter = new Intl.Segmenter('tr', { granularity: 'grapheme' });
const graphemes = value => [...segmenter.segment(String(value))].map(entry => entry.segment);

function textWidth(value, { bold = true } = {}) {
  return graphemes(value).reduce((sum, original) => {
    const character = original.replace(/\ufe0f/gu, '').normalize('NFD').replace(/\p{M}/gu, '').replace(/ı/gu, 'i');
    if (widths[character] != null) return sum + widths[character];
    const code = character.codePointAt(0);
    if (code >= 65 && code <= 90) return sum + (bold ? upper : regularUpper)[code - 65];
    if (code >= 97 && code <= 122) return sum + (bold ? lower : regularLower)[code - 97];
    if (code >= 48 && code <= 57) return sum + 7.786;
    return sum + (code > 0x2e7f ? 14 : 8.552);
  }, 0);
}

function padding(width) {
  const spaces = Math.max(0, Math.floor(width / widths['\u00a0']));
  const hairs = Math.max(0, Math.round((width - spaces * widths['\u00a0']) / widths['\u200a']));
  return '\u00a0'.repeat(spaces) + '\u200a'.repeat(hairs);
}

function padTo(value, width) { return value + padding(Math.max(0, width - textWidth(value))); }

function fitText(value, width) {
  if (textWidth(value) <= width) return value;
  const parts = graphemes(value);
  while (parts.length && textWidth(parts.join('') + '…') > width) parts.pop();
  return parts.join('') + '…';
}

module.exports = { textWidth, padding, padTo, fitText };
