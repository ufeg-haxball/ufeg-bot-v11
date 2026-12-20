// A result committed while a login is reading an older profile must win that
// race. Retain it ONLY for the in-flight session objects that could have read
// the old version; completed, offline users don't form a lifetime UID cache.
function createPendingCareerResults(getSessions) {
  const entries = new Map();
  const sessions = () => [...(getSessions() ?? [])];
  const reading = s => s.pending || s.autoLoginPending || s.accountReadDepth > 0;
  function prune() {
    if (!entries.size) return;
    const pending = new Set(sessions().filter(reading));
    for (const [uid,entry] of entries) {
      for (const session of entry.waiters) if (!pending.has(session)) entry.waiters.delete(session);
      if (!entry.waiters.size) entries.delete(uid);
    }
  }
  return {
    remember(result) {
      prune();
      const waiters = sessions().filter(reading);
      if (!waiters.length) return;
      const old = entries.get(result.uid);
      if (old && old.result.statsRevision > result.statsRevision) return;
      entries.set(result.uid, {result,waiters:new Set(waiters)});
    },
    get(session) { const entry=entries.get(session?.uid);return entry?.waiters.has(session)?entry.result:null; },
    prune, clear:()=>entries.clear(), size:()=>entries.size,
  };
}
module.exports={createPendingCareerResults};
