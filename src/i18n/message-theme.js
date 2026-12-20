const theme = require('../../config/message-theme.json');
const { format } = require('./message-format');

function validateMessageTheme(value = theme) {
  const fail = () => { throw Object.assign(new Error('Invalid V11 message theme'),
    { code: 'invalid_announcement_configuration' }); };
  const color = value => typeof value === 'string' && /^#[\da-f]{6}$/iu.test(value);
  const validSpec = spec => spec && ['normal', 'bold'].includes(spec.style)
    && Number.isInteger(spec.sound) && spec.sound >= 0 && spec.sound <= 2;
  if (!value?.labels || !value.events || !Object.hasOwn(value.labels, value.highestRank)) fail();
  for (const spec of Object.values(value.labels)) if (!validSpec(spec) || !color(spec.color)
    || ![spec.before, spec.after].every(n => Number.isInteger(n) && n >= 0 && n <= 16)) fail();
  for (const spec of Object.values(value.events)) if (!validSpec(spec)
    || !(color(spec.color) || color(spec.color?.red) && color(spec.color?.blue))
    || typeof spec.template !== 'string' || typeof spec.templateEN !== 'string') fail();
  for (const label of Object.values(value.rankLabels ?? {})) if (!Object.hasOwn(value.labels, label)) fail();
  return true;
}
validateMessageTheme();

const events = Object.freeze({
  'throwIn.awarded': 'throwIn',
  'throwIn.violation.entry': 'badThrow',
  'throwIn.violation.doubleTouch': 'badThrow',
  'corner.awarded': 'corner',
  'goalKick.awarded': 'goalKick',
  'offside.called': 'offside',
  'foul.called': 'foul',
  'referee.card.yellow': 'yellow',
  'freeKick.awarded': 'freeKick',
  'gameplay.advantage.start': 'advantage',
  'gameplay.advantage.played': 'advantage',
  'matchEnd.goalDifference': 'leadEnd',
  'matchEnd.winner': 'winner',
  'voteBan.progress': 'banVote',
});

function formatKey(language, key, params = {}) {
  const type = events[key];
  if (!type) return null;
  const team = params.teamId === 1 || params.avatar === theme.teams.red.icon
    || params.icon === theme.teams.red.icon || ['red', 'Red', theme.teams.red.teamTR].includes(params.team)
    ? 'red' : params.teamId === 2 || params.avatar === theme.teams.blue.icon
      || params.icon === theme.teams.blue.icon || ['blue', 'Blue', theme.teams.blue.teamTR].includes(params.team)
      ? 'blue' : undefined;
  let remaining = params.remaining;
  if (type === 'banVote' && Number.isFinite(params.remainingSeconds)) {
    const seconds = Math.max(0, Math.ceil(params.remainingSeconds));
    remaining = language === 'en' ? `${Math.floor(seconds / 60)} minutes ${seconds % 60} seconds`
      : `${Math.floor(seconds / 60)} dakika ${seconds % 60} saniye`;
  }
  return format(type, { ...params, remaining, team, language });
}

function sendTranslated(room, language, key, params = {}, id = null, options = {}) {
  const message = formatKey(language, key, params);
  room?.sendAnnouncement?.(message?.text ?? require('./index').t(language, key, params),
    id, message?.color ?? options.color ?? 0xfefefe,
    message?.style === 'bold' ? 'theme-bold' : message?.style ?? options.style ?? 'normal',
    message?.sound ?? options.sound ?? 1);
}

module.exports = { theme, events, formatKey, sendTranslated, validateMessageTheme };
