const { t, getInitialLanguage } = require('../../i18n');
const { randomUUID } = require('node:crypto');
const { createBanReport } = require('./ban-report');
const { hashBanConnection, validConnectionHash } = require('./ban-connection');

function createTimedBanSystem({ getRoom, getRepository, getSession = () => null,
  now = Date.now, scheduleTimeout = setTimeout, cancelTimeout = clearTimeout,
  reportScope = 'v11 Football #1', getVerifiedDiscordAccount = () => null, onBanApplied = () => {},
  journal = { async load() { return { bans: [], clears: [] }; }, async save() {} } } = {}) {
  const bans = new Map(), clears = new Map();
  const reported = new Set();
  let localPromise, loadPromise, flushPromise, finalizationWork, loaded = false, disposed = false;
  let queue = Promise.resolve(), retryTimer = null, flushAgain = false;
  const plain = record => Object.fromEntries(['uid', 'auth', 'name', 'banTime', 'enforceAt',
    'operationId', 'createdAt', 'explainBan', 'explainBanKey', 'persisted', 'audit', 'connHash']
    .filter(key => record[key] !== undefined && (key !== 'connHash' || validConnectionHash(record[key])))
    .map(key => [key, record[key]]));
  const valid = record => record && typeof record.auth === 'string' && record.auth
    && (record.uid == null || (typeof record.uid === 'string' && record.uid))
    && Number.isFinite(record.banTime);
  function serial(task) {
    const result = queue.then(task); queue = result.catch(() => {}); return result;
  }
  const saveLocal = () => journal.save({ bans: [...bans.values()].map(plain), clears: [...clears.values()] });
  function notifyApplied(record) {
    const audit = record.audit;
    if (!audit || reported.has(audit.operationId)) return;
    reported.add(audit.operationId);
    const failed = error => {
      reported.delete(audit.operationId);
      console.error('[BAN REPORT]', error?.code || 'prepare_failed');
    };
    try { void Promise.resolve(onBanApplied(structuredClone(audit))).catch(failed); }
    catch (error) { failed(error); }
  }
  function retry() {
    if (disposed || retryTimer != null) return;
    retryTimer = scheduleTimeout(() => { retryTimer = null; void flush(); }, 5000);
    retryTimer?.unref?.();
  }
  function addRoomBan(auth) {
    const result = getRoom()?.addAuthBan?.(auth);
    const id = Array.isArray(result) ? result[0] : result;
    if (id == null) throw new Error('room_ban_failed');
    return id;
  }
  function kickConnected(record) {
    const room = getRoom();
    for (const player of [...(room?.players ?? room?.getPlayerList?.() ?? [])]) {
      const session = getSession(player.id);
      if (player.auth !== record.auth && (!session?.uid || session.uid !== record.uid)) continue;
      const reason = record.explainBanKey ? t(session?.language || 'en', record.explainBanKey)
        : record.explainBan || t(session?.language || 'en', 'voteBan.kickReason');
      room.kickPlayer?.(player.id, reason.slice(0, 100), false);
    }
  }
  function cancelTimers(record) {
    if (record.timer != null) cancelTimeout(record.timer);
    if (record.kickTimer != null) cancelTimeout(record.kickTimer);
  }
  function enforce(record) {
    if (disposed || bans.get(record.auth) !== record || record.banTime <= now()) return;
    if (record.banId == null) record.banId = addRoomBan(record.auth);
    const delay = Math.max(0, (record.enforceAt || 0) - now());
    if (!delay) kickConnected(record);
    else {
      if (record.kickTimer != null) cancelTimeout(record.kickTimer);
      record.kickTimer = scheduleTimeout(() => {
        record.kickTimer = null;
        if (!disposed && bans.get(record.auth) === record && record.banTime > now()) kickConnected(record);
      }, delay);
      record.kickTimer?.unref?.();
    }
  }
  function scheduleExpiry(record, delay = record.banTime - now()) {
    if (disposed) return;
    if (record.timer != null) cancelTimeout(record.timer);
    record.timer = scheduleTimeout(() => {
      void serial(async () => {
        if (disposed) return;
        if (bans.get(record.auth) !== record) return;
        if (record.banTime > now()) { scheduleExpiry(record); return; }
        await removeLocal(record);
      }).then(() => flush()).catch(error => {
        console.error('[BAN EXPIRY]', error?.code || 'cleanup_failed');
        if (!disposed && bans.get(record.auth) === record) scheduleExpiry(record, 5000);
      });
    }, Math.max(0, Math.min(delay, 2_147_000_000)));
    record.timer?.unref?.();
  }
  function install(record, persisted = true) {
    const previous = bans.get(record.auth);
    if (previous) cancelTimers(previous);
    const active = { ...plain(record), persisted, banId: previous?.banId ?? null, timer: null, kickTimer: null };
    bans.set(active.auth, active); notifyApplied(active); enforce(active); scheduleExpiry(active);
    return active;
  }
  function ensureLocal() {
    if (!localPromise) localPromise = (async () => {
      const state = await journal.load();
      if (disposed) return;
      for (const record of state.clears || []) if (valid(record)) clears.set(record.auth, record);
      for (const record of state.bans || []) {
        if (!valid(record)) continue;
        if (record.banTime <= now()) clears.set(record.auth, { auth: record.auth, uid: record.uid, banTime: record.banTime });
        else install(record, record.persisted !== false);
      }
    })().catch(error => { localPromise = null; throw error; });
    return localPromise;
  }
  async function ready() {
    await ensureLocal();
    if (loaded || disposed) return;
    if (loadPromise) return loadPromise;
    loadPromise = (async () => {
      const records = await getRepository().listTimedBans();
      await serial(async () => {
        if (disposed) return;
        for (const record of records) {
          if (!valid(record)) continue;
          const removal = clears.get(record.auth);
          if (removal && removal.banTime >= record.banTime) continue;
          if (record.banTime <= now()) {
            clears.set(record.auth, { auth: record.auth, uid: record.uid, banTime: record.banTime }); continue;
          }
          const previous = bans.get(record.auth);
          if (!previous || previous.banTime < record.banTime) install(record);
          if (removal) clears.delete(record.auth);
        }
        await saveLocal(); loaded = true;
        if (clears.size || [...bans.values()].some(record => !record.persisted)) retry();
      });
    })().catch(error => { retry(); throw error; }).finally(() => { loadPromise = null; });
    return loadPromise;
  }
  async function removeLocal(record) {
    const removal = { auth: record.auth, uid: record.uid, banTime: record.banTime };
    bans.delete(record.auth); clears.set(record.auth, removal);
    try { await saveLocal(); }
    catch (error) { bans.set(record.auth, record); clears.delete(record.auth); throw error; }
    cancelTimers(record);
    try { if (record.banId != null) getRoom()?.removeBan?.(record.banId); }
    catch (error) {
      bans.set(record.auth, record); clears.delete(record.auth);
      scheduleExpiry(record, 5000); await saveLocal(); throw error;
    }
    if (record.audit?.operationId) reported.delete(record.audit.operationId);
  }
  function flush() {
    if (disposed) return Promise.resolve();
    if (flushPromise) { flushAgain = true; return flushPromise; }
    flushPromise = (async () => {
      do {
        flushAgain = false;
        await ready();
        if (disposed) return;
        for (const [auth, removal] of [...clears]) {
          const removed = await getRepository().clearTimedBan(removal);
          if (disposed) return;
          await serial(async () => {
            if (disposed) return;
            if (clears.get(auth) !== removal) return;
            clears.delete(auth); await saveLocal();
          });
          if (removed === false) { loaded = false; await ready(); }
        }
        for (const record of [...bans.values()]) {
          if (record.persisted || record.banTime <= now() || bans.get(record.auth) !== record) continue;
          await getRepository().saveTimedBan(plain(record));
          if (disposed) return;
          await serial(async () => {
            if (disposed) return;
            if (bans.get(record.auth) !== record) return;
            record.persisted = true;
            try { await saveLocal(); } catch (error) { record.persisted = false; throw error; }
          });
        }
      } while (flushAgain && !disposed);
    })().catch(error => {
      console.error('[BAN SYNC]', error?.code || 'sync_failed'); retry();
    }).finally(() => { flushPromise = null; });
    return flushPromise;
  }
  async function getActiveBan({ auth, uid, conn } = {}) {
    const connHash = hashBanConnection(conn);
    await ensureLocal();
    const find = () => [...bans.values()].find(record => record.banTime > now()
      && (record.auth === auth || (uid && record.uid === uid)
        || (connHash && record.connHash === connHash))) ?? null;
    const local = find(); if (local) return local;
    await ready(); return find();
  }
  async function banUser(record) {
    if (disposed || !valid(record) || record.banTime <= now()) throw new Error('invalid_ban');
    // Snapshot language/link status before asynchronous persistence or a native
    // kick removes the player's session. No private identity enters audit JSON.
    const target = (getRoom()?.players ?? getRoom()?.getPlayerList?.() ?? []).find(player =>
      player.auth === record?.auth || getSession(player.id)?.auth === record.auth
      || (record?.uid && getSession(player.id)?.uid === record.uid));
    const session = target && getSession(target.id);
    const incoming = { ...record, createdAt: record?.createdAt ?? now(), operationId: record?.operationId ?? `ban:${randomUUID()}` };
    incoming.connHash = hashBanConnection(target?.conn ?? session?.conn) ?? record.connHash;
    let discordAccount = null;
    try { discordAccount = getVerifiedDiscordAccount({ uid: record?.uid, auth: record?.auth, session }); }
    catch (error) { console.error('[BAN DISCORD LINK]', error?.code || 'lookup_failed'); }
    // The future integration supplies a server-verified cached identity. A
    // network lookup must not delay a kick or create an unhandled rejection.
    if (discordAccount && typeof discordAccount.then === 'function') {
      void Promise.resolve(discordAccount).catch(() => {});
      discordAccount = null;
      console.error('[BAN DISCORD LINK] cached_identity_required');
    }
    incoming.audit = createBanReport(incoming, { session: session ?? { language: getInitialLanguage(target) },
      discordAccount, scope: reportScope, now });
    record = incoming;
    await ensureLocal();
    await serial(async () => {
      if (disposed || !valid(record) || record.banTime <= now()) throw new Error('invalid_ban');
      const previous = bans.get(record.auth);
      if (previous?.banTime >= record.banTime) {
        // An older auth-only ban can acquire its connection when its target
        // is available again. Do not extend its deadline or duplicate audit.
        if (!previous.connHash && record.connHash) {
          const wasPersisted = previous.persisted;
          previous.connHash = record.connHash; previous.persisted = false;
          try { await saveLocal(); }
          catch (error) { delete previous.connHash; previous.persisted = wasPersisted; throw error; }
        }
        notifyApplied(previous); enforce(previous); scheduleExpiry(previous); return;
      }
      const removal = clears.get(record.auth);
      const active = { ...plain(record), persisted: false, banId: previous?.banId ?? null };
      if (!active.connHash && previous?.connHash) active.connHash = previous.connHash;
      bans.set(record.auth, active); clears.delete(record.auth);
      try { await saveLocal(); }
      catch (error) {
        if (previous) bans.set(record.auth, previous); else bans.delete(record.auth);
        if (removal) clears.set(record.auth, removal);
        throw error;
      }
      if (previous) {
        cancelTimers(previous);
        if (previous.audit?.operationId) reported.delete(previous.audit.operationId);
      }
      notifyApplied(active);
      enforce(active); scheduleExpiry(active);
    });
    await flush();
    return { success: true, persisted: bans.get(record.auth)?.persisted === true };
  }
  async function unbanUser(auth, expectedBanTime, expectedOperationId) {
    await ready();
    const result = await serial(async () => {
      if (disposed) throw new Error('ban_service_closed');
      const record = bans.get(auth);
      if (!record || (expectedBanTime != null && record.banTime !== expectedBanTime)
        || (expectedOperationId != null && record.operationId !== expectedOperationId)) return { success: false, reason: 'stale_selection' };
      await removeLocal(record); return { success: true };
    });
    if (!result.success) return result;
    await flush();
    if (bans.has(auth)) return { success: false, reason: 'stale_selection' };
    return { success: true, persisted: !clears.has(auth) };
  }
  async function clearAll() {
    await ready();
    await serial(async () => {
      if (disposed) throw new Error('ban_service_closed');
      for (const record of [...bans.values()]) await removeLocal(record);
      getRoom()?.clearBans?.();
    });
    await flush();
    return { success: bans.size === 0, persisted: clears.size === 0 };
  }
  async function listActiveBans() {
    await ready();
    return { success: true, entries: [...bans.values()].filter(record => record.banTime > now())
      .map(plain).sort((a, b) => a.banTime - b.banTime || (a.name || '').localeCompare(b.name || '')) };
  }
  function finalize() {
    if (finalizationWork) return finalizationWork;
    disposed = true;
    reported.clear();
    if (retryTimer != null) cancelTimeout(retryTimer);
    for (const record of bans.values()) cancelTimers(record);
    // A journal write already in progress must reach disk before process exit.
    // Pending remote calls are bounded by the bootstrap shutdown deadline.
    finalizationWork = Promise.all([localPromise, loadPromise, queue, flushPromise]);
    return finalizationWork;
  }
  return { ready, getActiveBan, banUser, unbanUser, clearAll, listActiveBans, flush, finalize,
    getResourceCounts: () => ({ bans:bans.size, clears:clears.size, reported:reported.size }) };
}

module.exports = { createTimedBanSystem };
