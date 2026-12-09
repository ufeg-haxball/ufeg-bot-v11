const copy = value => JSON.parse(JSON.stringify(value));
const team = player => typeof player?.team === 'object' ? player.team.id : player?.team;
const name = value => String(value ?? '').replace(/[\r\n\t]/gu, ' ');

// A compact, transport-independent report. Never reconstruct the final teams
// from shootout's temporary two-player teams or from all-time match participants.
function createMatchResultReportSystem({ getRoom, getPlayerName = player => player.name,
  isExcluded = () => false, now = Date.now } = {}) {
  let current = null;
  const players = () => getRoom()?.players ?? getRoom()?.getPlayerList?.() ?? [];
  function eventName(id, fallback) {
    const player = players().find(entry => entry.id === id);
    const value = name(player ? getPlayerName(player) : fallback);
    // Departed players no longer have a session; remove only their exact
    // runtime [ID] prefix, without looking up another player's current name.
    const prefix = `[${id}] `;
    return !player && value.startsWith(prefix) ? value.slice(prefix.length) : value;
  }
  function roster() {
    return Object.fromEntries([[1, 'red'], [2, 'blue']].map(([id, key]) => [key,
      players().filter(player => team(player) === id && !isExcluded(player.id))
        .map(player => ({ playerId: player.id, name: name(getPlayerName(player)) })),
    ]));
  }
  return {
    start({ id, startedAt }) { current = { matchId: id, startedAt, goals: [], teams: null, report: null }; },
    recordGoal(event) {
      if (!current || current.report || current.teams || ![1, 2].includes(event?.teamId)) return;
      current.goals.push({
        teamId: event.teamId, seconds: Math.max(0, Number(event.seconds) || 0),
        scorerId: event.scorerId ?? null, scorerName: eventName(event.scorerId, event.scorerName || 'Bilinmiyor'),
        assistId: event.ownGoal ? null : event.assistId ?? null,
        assistName: event.ownGoal || !event.assistName ? null : eventName(event.assistId, event.assistName),
        ownGoal: Boolean(event.ownGoal), penalty: !event.ownGoal && Boolean(event.penalty),
        score: copy(event.score),
      });
    },
    captureRegulationEnd() {
      if (current && !current.teams) current.teams = roster();
    },
    replacePlayer(oldId, newId) {
      if (!current?.teams || current.report) return;
      const replacement = players().find(player => player.id === newId);
      if (!replacement) return;
      for (const entries of Object.values(current.teams)) {
        const entry = entries.find(player => player.playerId === oldId);
        if (entry) {
          entry.playerId = newId;
          entry.name = name(getPlayerName(replacement));
        }
      }
    },
    finish({ score, shootoutScore = null, winningTeamId = null } = {}) {
      if (!current) return null;
      if (!current.report) {
        const connected = new Set(players().filter(player => !isExcluded(player.id)).map(player => player.id));
        const teams = current.teams ?? roster();
        current.report = {
          schemaVersion: 1, matchId: current.matchId, startedAt: current.startedAt, endedAt: now(),
          winningTeamId, score: copy(score ?? { red: 0, blue: 0 }),
          shootoutScore: shootoutScore ? copy(shootoutScore) : null,
          teams: Object.fromEntries(Object.entries(teams).map(([key, entries]) =>
            [key, entries.filter(entry => connected.has(entry.playerId))])),
          goals: current.goals,
        };
      }
      return copy(current.report);
    },
  };
}

module.exports = { createMatchResultReportSystem };
