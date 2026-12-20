const { textWidth, padding } = require('../../commands/rank-card-layout');

// Emoji fallback glyphs need their own advances in the proportional chat font.
// Do not rely on browser-dependent tab stops or character counts for alignment.
const EMOJI_WIDTHS = new Map([
  ['📈', 18.245], ['⏱', 14], ['🏄', 19.223], ['🥷', 19.223],
  ['⚽', 19.223], ['🎯', 19.223], ['🥾', 19.223], ['🧠', 19.223],
  ['✅', 19.223], ['❌', 19.223], ['👀', 19.223], ['💬', 19.223],
  ['🧤', 19.223],
]);
const segmenter = new Intl.Segmenter('tr', { granularity: 'grapheme' });
const GAP = textWidth('\u00a0\u00a0\u00a0');

function cellWidth(text) {
  let width = 0;
  for (const { segment } of segmenter.segment(text)) {
    width += EMOJI_WIDTHS.get(segment.replace(/\ufe0f/gu, '')) ?? textWidth(segment);
  }
  return width;
}

function alignStatColumns(summary) {
  const rows = String(summary).split('\n').map(line => line.split(/ {3,}/u));
  if (rows.length !== 2 || rows.some(row => row.length !== 6)) return summary;
  const starts = [0];
  for (let column = 0; column < 5; column++) {
    starts.push(starts[column] + Math.max(...rows.map(row => cellWidth(row[column]))) + GAP);
  }
  return rows.map(row => {
    let line = row[0];
    for (let column = 1; column < row.length; column++) {
      // Correct accumulated rounding as well as the preceding cell's width.
      line += padding(Math.max(0, starts[column] - cellWidth(line))) + row[column];
    }
    return line;
  }).join('\n');
}

module.exports = { alignStatColumns };
