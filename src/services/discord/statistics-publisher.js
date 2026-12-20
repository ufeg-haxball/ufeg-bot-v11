const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { buildStatisticsMessage } = require('./statistics-message');

function createStatisticsPublisher({ directory, channelId, getStatistics, roomName, now = Date.now, onError = () => {} }) {
  const file = path.join(directory, `statistics-${channelId}.json`);
  let state, requestedBeforeLoad = null, writeWork = Promise.resolve(), dirty = true;
  const report = code => { try { onError(code); } catch {} };
  const initialize = () => (async () => {
    await fs.mkdir(directory, { recursive: true });
    let saved;
    try { saved = JSON.parse(await fs.readFile(file, 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw new Error('discord_statistics_state_invalid'); }
    if (saved && (saved.channelId !== channelId || (saved.messageId != null && !/^\d{17,20}$/u.test(saved.messageId)))) {
      throw new Error('discord_statistics_state_invalid');
    }
    state = { version: 1, channelId, messageId: saved?.messageId ?? null,
      pendingId: requestedBeforeLoad ?? saved?.pendingId ?? randomUUID(), updatedAt: saved?.updatedAt ?? null };
    return true;
  })().catch(() => { report('discord_statistics_state_unavailable'); return false; });
  let ready = initialize();

  function persist() {
    writeWork = writeWork.then(async () => {
      if (!await ready) ready = initialize();
      if (!await ready) throw new Error('discord_statistics_state_unavailable');
      while (dirty) {
        const json = JSON.stringify(state); dirty = false;
        try {
          await fs.writeFile(`${file}.tmp`, json, { mode: 0o600 });
          await fs.rename(`${file}.tmp`, file);
        } catch (error) { dirty = true; throw error; }
      }
    });
    // A failed write remains pending in state and is retried on the next pump.
    const result = writeWork;
    writeWork = result.catch(() => {});
    return result;
  }
  function requestRefresh() {
    const id = randomUUID();
    if (state) state.pendingId = id;
    else requestedBeforeLoad = id;
    dirty = true;
    void persist().catch(() => report('discord_statistics_write_failed'));
    return true;
  }
  async function snapshot(signal) {
    let abort;
    const aborted = new Promise((resolve, reject) => {
      abort = () => reject(new Error('discord_statistics_cancelled'));
      if (signal.aborted) abort();
      else signal.addEventListener('abort', abort, { once: true });
    });
    try {
      return await Promise.race([Promise.resolve().then(() => {
        if (signal.aborted) throw new Error('discord_statistics_cancelled');
        return getStatistics();
      }), aborted]);
    } catch {
      throw Object.assign(new Error('discord_statistics_read_failed'), { retryMs: 30000, local: true });
    } finally { signal.removeEventListener('abort', abort); }
  }
  return {
    requestRefresh,
    async deliver(client, signal) {
      await persist();
      if (!state.pendingId || signal.aborted) return { sent: false };
      const pendingId = state.pendingId;
      const boards = await snapshot(signal);
      // A second committed match arrived while reading. Fetch the newest
      // snapshot next time instead of overwriting it with older standings.
      if (pendingId !== state.pendingId || signal.aborted) return { sent: false };
      const updatedAt = now();
      const payload = buildStatisticsMessage(boards, { roomName: roomName || 'REAL SOCCER', updatedAt });
      const nonce = createHash('sha256').update(`statistics:${channelId}:${pendingId}`).digest('hex').slice(0, 24);
      let response;
      if (state.messageId) {
        try { response = await client.edit(channelId, state.messageId, payload, { signal }); }
        catch (error) {
          // Only Unknown Message permits replacement. Missing permissions or
          // Unknown Channel must not create a stream of duplicate messages.
          if (error.status !== 404 || error.discordCode !== 10008) throw error;
          state.messageId = null; dirty = true; await persist(); return { sent: false };
        }
      } else response = await client.send(channelId, payload, { nonce, signal });
      const messageId = response.id ?? state.messageId;
      if (!/^\d{17,20}$/u.test(messageId ?? '')) throw new Error('discord_statistics_message_id_missing');
      state.messageId = messageId;
      state.updatedAt = updatedAt;
      if (pendingId === state.pendingId) state.pendingId = null;
      dirty = true;
      await persist();
      return { ...response, sent: true };
    },
    flush: persist,
    getState: () => ({ pending: state ? Boolean(state.pendingId) : true }),
  };
}

module.exports = { createStatisticsPublisher };
