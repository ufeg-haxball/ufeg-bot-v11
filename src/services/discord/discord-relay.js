const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { createDiscordClient } = require('./discord-client');
const { formatChatLines, batchChatLines } = require('./chat-message');
const { createStatisticsPublisher } = require('./statistics-publisher');
const hash = value => createHash('sha256').update(value).digest('hex').slice(0, 24);

function createDiscordRelay({ enabled = false, token = '', matchChannelId = '', chatChannelId = '', banChannelId = '',
  statsChannelId = '', getStatistics, roomName = '',
  directory = path.resolve(__dirname, '../../../data/discord-outbox'), client,
  now = Date.now, schedule = setTimeout, cancel = clearTimeout,
  onError = code => console.error('[DISCORD]', code), autoStart = true,
} = {}) {
  const active = enabled && Boolean(token) && Boolean(matchChannelId || chatChannelId || banChannelId || statsChannelId);
  const transport = active ? client ?? createDiscordClient({ token }) : null;
  const pending = new Map();
  let chatLines = [], chatBytes = 0, pendingBytes = 0;
  let writeWork = Promise.resolve(), worker = null, timer = null, closed = false, stopping = false, finalization;
  let globalUntil = 0, statisticsUntil = 0, lastError = null, lastErrorAt = -Infinity;
  const blockedUntil = new Map();
  const controller = new AbortController();
  const counts = { queued: 0, sent: 0, failed: 0, retries: 0, rejected: 0 };
  const report = code => {
    if (code !== lastError || now() - lastErrorAt >= 60000) {
      lastError = code; lastErrorAt = now();
      try { onError(code); } catch {}
    }
  };
  const statistics = active && statsChannelId ? createStatisticsPublisher({ directory,
    channelId: statsChannelId, getStatistics, roomName, now, onError: report }) : null;
  const initialize = () => Promise.all(['pending', 'sent', 'failed'].map(name =>
    fs.mkdir(path.join(directory, name), { recursive: true }))).then(() => true).catch(() => {
    report('discord_outbox_unavailable'); return false;
  });
  let ready = active ? initialize() : Promise.resolve(false);
  function arm(delay = 1000) {
    if (!active || stopping || closed || !autoStart || timer != null) return;
    timer = schedule(() => { timer = null; void pump(); }, Math.min(2147483647, Math.max(50, delay)));
    timer?.unref?.();
  }
  async function writeDurably(file, value) {
    await fs.writeFile(`${file}.tmp`, JSON.stringify(value), { mode: 0o600 });
    await fs.rename(`${file}.tmp`, file);
  }
  function persist() {
    writeWork = writeWork.then(async () => {
      if (!active) return;
      if (!await ready) ready = initialize();
      if (!await ready) return;
      for (const [id, entry] of pending) {
        try {
          // A duplicate save callback must not reset partial delivery progress.
          const file = path.join(directory, 'pending', `${id}.json`);
          const exists = await fs.access(file).then(() => true, () => false);
          const sent = entry.job.kind !== 'chat' && await fs.access(path.join(directory, 'sent', `${id}.json`)).then(() => true, () => false);
          if (!exists && !sent) await writeDurably(file, entry.job);
          pending.delete(id); pendingBytes -= entry.bytes;
        } catch { report('discord_outbox_write_failed'); break; }
      }
    }).catch(() => report('discord_outbox_write_failed'));
    return writeWork;
  }
  function enqueue(job) {
    if (pending.has(job.id)) return true;
    const bytes = Buffer.byteLength(JSON.stringify(job));
    // A broken disk must not turn Discord logging into an unlimited RAM leak.
    if (pendingBytes + bytes > 2 * 1024 * 1024 || pending.size >= 500) {
      counts.rejected++; report('discord_outbox_memory_limit'); return false;
    }
    pending.set(job.id, { job: JSON.parse(JSON.stringify(job)), bytes }); pendingBytes += bytes; counts.queued++;
    void persist(); arm(); return true;
  }
  function flushChat() {
    if (!chatLines.length) return;
    const job = { version: 1, id: `chat-${now()}-${randomUUID()}`, kind: 'chat',
      channelId: chatChannelId, messages: batchChatLines(chatLines), cursor: 0, createdAt: now() };
    if (enqueue(job)) { chatLines = []; chatBytes = 0; }
  }
  async function oldest(kind) {
    let first = null;
    const handle = await fs.opendir(path.join(directory, 'pending'));
    // Only filenames are examined; one payload/replay is loaded at a time.
    for await (const entry of handle) if (entry.isFile() && entry.name.startsWith(`${kind}-`) && entry.name.endsWith('.json')) {
      if (first == null || entry.name < first) first = entry.name;
    }
    return first;
  }
  async function deliver(filename) {
    const file = path.join(directory, 'pending', filename);
    let job;
    try { job = JSON.parse(await fs.readFile(file, 'utf8')); }
    catch { await fs.rename(file, path.join(directory, 'failed', filename)); counts.failed++; report('discord_job_invalid'); return; }
    if (!job || !['chat', 'match', 'ban'].includes(job.kind) || !Array.isArray(job.messages)
      || !Number.isInteger(job.cursor) || job.cursor < 0 || job.cursor > job.messages.length
      || !/^\d{17,20}$/u.test(job.channelId)) {
      await fs.rename(file, path.join(directory, 'failed', filename)); counts.failed++; report('discord_job_invalid'); return;
    }
    if ((blockedUntil.get(job.channelId) ?? 0) > now()) return;
    try {
      while (job.cursor < job.messages.length && !closed && !stopping) {
        const message = job.messages[job.cursor];
        const result = await transport.send(job.channelId, message, {
          file: job.kind === 'match' && job.cursor === 0 ? { path: job.replayPath, name: job.replayName } : undefined,
          nonce: hash(`${job.id}:${job.cursor}`), signal: controller.signal,
        });
        job.cursor++; counts.sent++;
        // Save each part's progress, so a long match report resumes correctly.
        await writeDurably(file, job);
        if (result.delayMs > 0) {
          blockedUntil.set(job.channelId, now() + result.delayMs);
          break;
        }
      }
      if (job.cursor === job.messages.length) {
        if (job.kind !== 'chat') await writeDurably(path.join(directory, 'sent', filename), {
          id: job.id, channelId: job.channelId, sentAt: now(), parts: job.cursor,
        });
        await fs.unlink(file);
      }
    } catch (error) {
      if (closed || stopping) return; // Abort preserves the durable job for the next start.
      if (error.permanent) {
        await fs.rename(file, path.join(directory, 'failed', filename)); counts.failed++;
      } else {
        counts.retries++;
        const deadline = now() + Math.max(1000, error.retryMs || 5000);
        blockedUntil.set(job.channelId, deadline);
        if (error.global) globalUntil = deadline;
      }
      report(/^discord_[a-z0-9_]+$/u.test(error.message) ? error.message : 'discord_delivery_failed');
    }
  }
  function pump() {
    if (!active || closed || stopping) return Promise.resolve();
    if (worker) return worker;
    worker = (async () => {
      flushChat(); await persist();
      if (!await ready || now() < globalUntil) return;
      // A failing channel must not prevent delivery to other channels.
      for (const [kind, channelId] of [['match', matchChannelId], ['ban', banChannelId], ['chat', chatChannelId]]) {
        if (!channelId || closed || stopping || now() < globalUntil || (blockedUntil.get(channelId) ?? 0) > now()) continue;
        const filename = await oldest(kind);
        if (filename) await deliver(filename);
      }
      if (statistics && !closed && !stopping && now() >= globalUntil && now() >= statisticsUntil
        && now() >= (blockedUntil.get(statsChannelId) ?? 0)) {
        try {
          const result = await statistics.deliver(transport, controller.signal);
          if (result.sent) counts.sent++;
          if (result.delayMs > 0) blockedUntil.set(statsChannelId, now() + result.delayMs);
        } catch (error) {
          if (closed || stopping) return;
          counts.retries++;
          const deadline = now() + Math.max(1000, error.retryMs || (error.permanent ? 300000 : 5000));
          statisticsUntil = deadline;
          if (!error.local) blockedUntil.set(statsChannelId, deadline);
          if (error.global) globalUntil = deadline;
          report(/^discord_[a-z0-9_]+$/u.test(error.message) ? error.message : 'discord_statistics_failed');
        }
      }
    })().catch(() => report('discord_outbox_processing_failed')).finally(() => {
      worker = null; arm();
    });
    return worker;
  }
  function stopSending() {
    stopping = true;
    if (timer != null) { cancel(timer); timer = null; }
    controller.abort();
    // Shutdown may still finish a replay or ban audit; keep accepting those
    // local jobs until finalize(), but stop network requests immediately.
    flushChat(); void persist();
  }
  if (active) arm();
  return {
    enqueueChat(event) {
      if (!active || closed || !chatChannelId) return false;
      const lines = formatChatLines({ ...event, at: event.at ?? now(), roomName });
      const bytes = lines.reduce((sum, line) => sum + Buffer.byteLength(line), 0);
      if (chatBytes + bytes > 256 * 1024) {
        counts.rejected++; report('discord_chat_buffer_limit'); return false;
      }
      chatLines.push(...lines); chatBytes += bytes;
      arm(); return true;
    },
    enqueueMatch(details) {
      if (!active || closed || !matchChannelId || details.reason !== 'ended' || !details.result?.discord?.messages?.length) return false;
      return enqueue({ version: 1, id: `match-${details.startedAt ?? 0}-${hash(path.resolve(details.file))}`, kind: 'match',
        channelId: matchChannelId, replayPath: path.resolve(details.file), replayName: path.basename(details.file),
        messages: details.result.discord.messages, cursor: 0, createdAt: now() });
    },
    enqueueBan(details) {
      const report = details?.report, ban = report?.ban;
      if (!active || closed || !banChannelId || !report?.discord?.payload
        || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/iu.test(ban?.operationId ?? '')) return false;
      return enqueue({ version: 1, id: `ban-${ban.createdAt}-${ban.operationId}`, kind: 'ban',
        channelId: banChannelId, messages: [report.discord.payload], cursor: 0, createdAt: ban.createdAt });
    },
    requestStatisticsRefresh: () => active && !closed && statistics ? statistics.requestRefresh() : false,
    stopSending,
    pump,
    flush: async () => { flushChat(); await persist(); await statistics?.flush(); },
    getState: () => ({ enabled: active, ...counts, bufferedChatLines: chatLines.length,
      pendingMemoryJobs: pending.size, pendingMemoryBytes: pendingBytes, sending: Boolean(worker),
      statisticsPending: statistics?.getState().pending ?? false }),
    finalize() {
      if (finalization) return finalization;
      stopSending(); closed = true;
      // Shutdown waits for local persistence, never for Discord availability.
      finalization = (async () => {
        flushChat(); await persist();
        // A full in-memory write queue may become available after persist().
        flushChat(); await persist(); await worker; await statistics?.flush();
        if (pending.size || chatLines.length) throw new Error('discord_outbox_shutdown_write_failed');
      })();
      return finalization;
    },
  };
}

module.exports = { createDiscordRelay };
