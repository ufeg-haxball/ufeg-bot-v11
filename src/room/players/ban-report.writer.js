const fs = require('node:fs/promises');
const path = require('node:path');
const { buildBanReportMessage } = require('./ban-report');
const { reserveBanReportNumber } = require('./ban-report-number');

function createBanReportWriter({ directory = path.resolve(__dirname, '../../../data/ban-reports'),
  retryMs = 5000, scheduleTimeout = setTimeout, cancelTimeout = clearTimeout,
  onPrepared = () => {}, onError = error => console.error('[BAN REPORT]', error?.code || error?.message) } = {}) {
  const pending = new Map();
  let work = Promise.resolve(), retryTimer = null, disposed = false;
  const reportError = error => { try { onError(error); } catch {} };
  function flush() {
    work = work.then(async () => {
      for (const [id, report] of pending) {
        const file = path.join(directory, `ban-${id}.json`);
        try {
          await fs.mkdir(directory, { recursive: true });
          let exists = false;
          try { await fs.access(file); exists = true; } catch (error) { if (error.code !== 'ENOENT') throw error; }
          let job;
          if (!exists) {
            const operationNumber = await reserveBanReportNumber(directory, id);
            job = buildBanReportMessage({ ...report, operationNumber });
            await fs.writeFile(`${file}.tmp`, JSON.stringify(job, null, 2), { mode: 0o600 });
            await fs.rename(`${file}.tmp`, file);
          }
          pending.delete(id);
          // Restoring an active ban after restart must not emit a second event.
          if (!exists) {
            try { void Promise.resolve(onPrepared({ file, report: job })).catch(reportError); }
            catch (error) { reportError(error); }
          }
        } catch (error) { reportError(error); }
      }
      if (!pending.size && retryTimer != null) { cancelTimeout(retryTimer); retryTimer = null; }
      if (pending.size && !disposed && retryTimer == null) {
        retryTimer = scheduleTimeout(() => { retryTimer = null; void flush(); }, retryMs);
        retryTimer?.unref?.();
      }
    });
    return work;
  }
  return {
    enqueue(report) {
      if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/iu.test(report?.operationId ?? '')) {
        reportError(new Error('invalid_ban_report_id')); return Promise.resolve();
      }
      try { if (!pending.has(report.operationId)) pending.set(report.operationId, structuredClone(report)); }
      catch (error) { reportError(error); }
      return flush();
    },
    flush,
    finalize() {
      disposed = true;
      if (retryTimer != null) cancelTimeout(retryTimer);
      retryTimer = null;
      return flush();
    },
    getState: () => ({ pendingCount: pending.size }),
  };
}

module.exports = { createBanReportWriter };
