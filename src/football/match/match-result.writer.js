const path = require('node:path');
const { createMatchArchiveWriter } = require('./match-archive.writer');

// Only aggregate contributions are queued. No full telemetry or credentials.
function createMatchResultWriter({ getRepository, onRecorded = () => {}, directory,
  scheduleTimeout, cancelTimeout, retryMs } = {}) {
  const writer = createMatchArchiveWriter({
    directory: directory ?? path.resolve(__dirname, '../../../data/result-outbox'),
    scheduleTimeout, cancelTimeout, retryMs,
    // Do not let later matches evict a partially committed result from the
    // repository's bounded idempotency ledger before that result is retried.
    stopOnFailure: true,
    getRepository: () => ({ async saveMatchArchive(match) {
      const repository = getRepository();
      if (typeof repository.recordMatchResults !== 'function') throw new Error('match_result_repository_missing');
      const appearances = typeof repository.recordPositionAppearances === 'function'
        ? await repository.recordPositionAppearances(match.players, { matchId: match.matchId }) : [];
      const results = typeof repository.recordMatchResults === 'function'
        ? await repository.recordMatchResults(match.players, {
          matchId: match.matchId, winningTeamId: match.winningTeamId,
          phase: match.phase, reason: match.reason, endedAt: match.endedAt,
        }) : [];
      onRecorded({ appearances, results });
    } }),
  });
  return { ...writer, enqueue(match) {
    if (match?.reason !== 'ended') return Promise.resolve();
    return writer.enqueue({ matchId: match.matchId, winningTeamId: match.winningTeamId,
      phase: match.phase, reason: match.reason,
      startedAt: match.startedAt, endedAt: match.endedAt,
      players: (match.players ?? []).filter(player => player.uid).map(player => ({
        uid: player.uid, name: player.name, teamId: player.teamId,
        primaryPosition: player.primaryPosition, positionSlot: player.positionSlot, rating: player.rating,
        stats: player.stats, time: player.time, cards: player.cards,
        ...(player.extra?.positionTicks || player.extra?.slotTicks || player.extra?.positioning ? { extra: {
          ...(player.extra.positioning ? { positioning: player.extra.positioning } : {}),
          ...(player.extra.positionTicks ? { positionTicks: player.extra.positionTicks } : {}),
          ...(player.extra.slotTicks ? { slotTicks: player.extra.slotTicks } : {}),
        } } : {}),
      })) });
  } };
}

module.exports = { createMatchResultWriter };
