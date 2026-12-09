const { randomUUID } = require('node:crypto');
const { t, normalizeLanguage } = require('../../i18n');
const { candidateNumber } = require('./ban-report-number');
const text = value => String(value ?? '').replace(/[\r\n\t]/gu, ' ');
const block = value => `\`\`\`\n${Array.from(text(value).replace(/`/gu, "'")).slice(0, 1000).join('')}\n\`\`\``;
const SOURCE_KEYS = { red_card: 'banReport.reason.redCard', position: 'banReport.reason.position',
  vote: 'banReport.reason.vote', room_level: 'banReport.reason.roomLevel' };

function createBanReport(record, { session, discordAccount = null, scope = 'v11 Football #1', now = Date.now } = {}) {
  const context = record.reportContext ?? {};
  const language = normalizeLanguage(context.language ?? session?.language);
  let source = context.source;
  if (!source) source = record.explainBanKey === 'redCard.banReason' ? 'red_card'
    : record.explainBanKey === 'positionViolation.banReason' ? 'position'
      : record.explainBanKey === 'voteBan.kickReason' ? 'vote' : 'moderation';
  const linked = discordAccount?.verified === true && typeof discordAccount.id === 'string'
    && /^\d{15,22}$/u.test(discordAccount.id);
  const actorType = context.actorType === 'player' ? 'player' : 'system';
  const unspecified = `${t(language, 'admin.noReason').replace(/[.\s]+$/u, '')}.`;
  // The native kick may explain the one-hour duration. That explanatory text
  // is not a moderator-supplied reason for the audit/Discord report.
  let reason = record.explainBanKey === 'admin.oneHourBanReason' ? unspecified
    : SOURCE_KEYS[source] ? t(language, SOURCE_KEYS[source]) : text(record.explainBan).trim();
  if (!SOURCE_KEYS[source] && record.explainBanKey && record.explainBanKey !== 'admin.oneHourBanReason') {
    try { reason = t(language, record.explainBanKey); } catch { /* Keep the supplied moderator reason. */ }
  }
  return {
    schemaVersion: 1, operationId: randomUUID(), language,
    playerName: text(record.name || session?.name || '-'),
    discordLinked: linked, discordUserId: linked ? String(discordAccount.id) : null,
    moderator: { type: actorType, name: actorType === 'player' ? text(context.actorName || '-') : t(language, 'banReport.system') },
    source, reason: reason || unspecified, scope: text(scope),
    createdAt: Number.isFinite(record.createdAt) ? record.createdAt : now(), expiresAt: record.banTime,
  };
}

function buildBanReportMessage(report) {
  const operationNumber = report.operationNumber ?? candidateNumber(report.operationId);
  if (!/^[1-9]\d{7}$/u.test(operationNumber)) throw new Error('invalid_ban_report_number');
  const language = normalizeLanguage(report.language);
  const date = value => new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Istanbul',
    day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(new Date(value)).replace(',', '');
  const fields = [
    ['operation', operationNumber], ['player', report.playerName],
    ['linked', t(language, report.discordLinked ? 'banReport.yes' : 'banReport.no')],
    ['moderator', report.moderator.name], ['reason', report.reason], ['scope', report.scope],
    ['date', date(report.createdAt)], ['unbanDate', date(report.expiresAt)],
  ].map(([key, value]) => ({ name: t(language, `banReport.field.${key}`), value: block(value), inline: false }));
  return { schemaVersion: 1, ban: { ...structuredClone(report), operationNumber }, discord: {
    payload: { allowed_mentions: { parse: [] }, embeds: [{ title: t(language, 'banReport.title'), color: 0x808080, fields }] },
  } };
}

module.exports = { createBanReport, buildBanReportMessage };
