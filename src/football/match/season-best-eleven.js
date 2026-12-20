const defaults = require('../../../config/rules/season-best-eleven.config');
const formation = require('../../../config/formations/4-2-3-1');
const number = v => Number.isFinite(Number(v)) ? Math.max(0, Number(v)) : 0;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function selectSeasonBestEleven(receipts, accounts, settings = defaults, now = Date.now()) {
  const start = Date.parse(settings.season.start), end = Date.parse(settings.season.end);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) throw new Error('invalid_best_eleven_season');
  const names = new Map(accounts.filter(a => a?.uid && a.displayName).map(a => [a.uid, a.displayName]));
  const slots = formation.bestEleven, totals = new Map(), seen = new Set();
  for (const receipt of receipts) {
    const r = receipt?.performance, uid = receipt?.uid;
    if (!r || !names.has(uid) || !r.matchId || seen.has(`${uid}:${r.matchId}`)
      || !(r.playedAt >= start && r.playedAt < end && r.playedAt <= now)
      || !Number.isFinite(r.matchRating) || r.matchRating < 1 || r.matchRating > 10 || !(r.seconds > 0)) continue;
    seen.add(`${uid}:${r.matchId}`);
    const tickTotal = Object.values(r.slotTicks || {}).reduce((n, v) => n + number(v), 0);
    for (const slot of slots) {
      // Split a match by its actual slot time. Never assign a whole multi-role
      // match's actions to every slot, or infer a slot from lifetime profiles.
      const fraction = tickTotal > 0 ? number(r.slotTicks[slot.key]) / tickTotal : r.position === slot.key ? 1 : 0;
      const seconds = r.seconds * fraction;
      if (seconds < settings.minimumAppearanceSeconds) continue;
      const key = `${uid}:${slot.key}`;
      const a = totals.get(key) || { uid, slotKey: slot.key, role: slot.role, matches: 0,
        seconds: 0, ratingSeconds: 0, actions: {}, cleanSheets: 0 };
      a.matches++; a.seconds += seconds; a.ratingSeconds += seconds * r.matchRating;
      a.cleanSheets += number(r.stats?.cleanSheets) * fraction;
      for (const stat of ['goals', 'assists', 'tackles', 'interceptions', 'expectedAssists', 'saves', 'goalsConceded'])
        a.actions[stat] = number(a.actions[stat]) + number(r.stats?.[stat]) * fraction;
      totals.set(key, a);
    }
  }
  const candidates = [...totals.values()].filter(a => a.matches >= settings.minimumMatches
    && a.seconds >= settings.minimumSlotSeconds).map(a => {
    const priorSeconds = settings.priorMatchEquivalents * 900;
    const rating = (a.ratingSeconds + settings.priorRating * priorSeconds) / (a.seconds + priorSeconds);
    const per15 = stat => number(a.actions[stat]) * 900 / a.seconds;
    let bonus;
    if (a.role === 'goalkeeper') bonus = per15('saves') * .06 - per15('goalsConceded') * .12
      + a.cleanSheets / a.matches * .20;
    else if (a.role === 'defender') bonus = (per15('tackles') + per15('interceptions')) * .025
      + a.cleanSheets / a.matches * .10;
    else if (a.role === 'midfielder') bonus = per15('assists') * .10 + per15('expectedAssists') * .06;
    else bonus = per15('goals') * .10 + per15('assists') * .04;
    return { ...a, displayName: names.get(a.uid), averageRating: a.ratingSeconds / a.seconds,
      score: rating + clamp(bonus, -.5, .5) };
  });
  // A maximum-weight matching: prioritize filling all available slots, then
  // maximize total score. One UID can occupy only one slot.
  const byUid = new Map();
  slots.forEach((s, index) => candidates.filter(a => a.slotKey === s.key)
    .sort((a, b) => b.score - a.score || b.seconds - a.seconds || a.uid.localeCompare(b.uid))
    .slice(0, slots.length).forEach(a => {
      if (!byUid.has(a.uid)) byUid.set(a.uid, []);
      byUid.get(a.uid).push({ ...a, index });
    }));
  let states = new Map([[0, { score: 0, entries: [] }]]);
  for (const uid of [...byUid.keys()].sort()) {
    const next = new Map(states);
    for (const [mask, state] of states) for (const a of byUid.get(uid)) {
      if (mask & (1 << a.index)) continue;
      const newMask = mask | (1 << a.index), score = state.score + a.score;
      if (!next.has(newMask) || score > next.get(newMask).score + 1e-9)
        next.set(newMask, { score, entries: [...state.entries, a] });
    }
    states = next;
  }
  const best = [...states.values()].sort((a, b) => b.entries.length - a.entries.length || b.score - a.score)[0];
  return { season: { ...settings.season }, calculatedAt: now,
    entries: slots.map(slot => {
      const candidate = best.entries.find(a => a.slotKey === slot.key);
      return { slotKey: slot.key, role: slot.role, position: { ...slot.position },
        player: candidate ? { uid: candidate.uid, displayName: candidate.displayName,
          score: candidate.score, averageRating: candidate.averageRating,
          matches: candidate.matches, seconds: candidate.seconds } : null };
    }) };
}
module.exports = { selectSeasonBestEleven };
