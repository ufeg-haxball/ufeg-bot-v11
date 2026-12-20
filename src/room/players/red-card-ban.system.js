const { t } = require('../../i18n');
const { hashBanConnection } = require('./ban-connection');

function createRedCardBanSystem({ getSession, getTimedBans, scheduleTimeout = setTimeout,
  cancelTimeout = clearTimeout, now = Date.now, banMinutes = 15,
  getConnection = id => getSession(id)?.conn,
  reasonKey = 'redCard.banReason', operationPrefix = 'red-card' } = {}) {
  const pending = new Map();
  let disposed = false;
  async function attempt(record) {
    if (disposed) return;
    try {
      const bans = getTimedBans();
      if (!bans) throw new Error('ban_service_unavailable');
      await bans.banUser(record);
      pending.delete(record.auth);
    } catch (error) {
      console.error('[DISCIPLINE BAN]', error?.code || 'save_failed');
      if (!disposed && record.banTime > now()) {
        record.timer = scheduleTimeout(() => attempt(record), 5000);
        record.timer?.unref?.();
      }
      else pending.delete(record.auth);
    }
  }
  return {
    award(id, displaySeconds = 2) {
      const session = getSession(id);
      if (disposed || !session?.uid || !session.auth || pending.has(session.auth)) return;
      const createdAt = now();
      const record = { uid: session.uid, auth: session.auth, name: session.name,
        connHash: hashBanConnection(getConnection(id)),
        createdAt, banTime: createdAt + displaySeconds * 1000 + banMinutes * 60_000,
        enforceAt: createdAt + displaySeconds * 1000,
        operationId: `${operationPrefix}:${session.uid}:${createdAt}`,
        reportContext: { language: session.language, actorType: 'system',
          source: operationPrefix === 'position-violation' ? 'position' : 'red_card' },
        explainBan: t('tr', reasonKey), explainBanKey: reasonKey };
      pending.set(record.auth, record);
      // Persist immediately; only the native kick waits for the card display.
      void attempt(record);
    },
    finalize() {
      disposed = true;
      for (const record of pending.values()) cancelTimeout(record.timer);
      pending.clear();
    },
  };
}

module.exports = { createRedCardBanSystem, createDisciplineBanSystem: createRedCardBanSystem };
