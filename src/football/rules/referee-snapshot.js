function vector(value) {
  return Number.isFinite(value?.x) && Number.isFinite(value?.y)
    ? { x: value.x, y: value.y } : null;
}

// Detached collision-time data: queued decisions must not read a newer frame.
function captureRefereeSnapshot(room, { isPlayerExcluded = () => false } = {}) {
  const ball = room?.getBall?.();
  return {
    ball: ball && { pos: vector(ball.pos), speed: vector(ball.speed),
      gravity: vector(ball.gravity), damping: ball.damping ?? 0.99, radius: ball.radius ?? 7.8 },
    players: (room?.players ?? room?.getPlayerList?.() ?? [])
      .filter(player => !isPlayerExcluded(player.id)).map(player => {
        const disc = player.disc ?? room?.getPlayerDisc?.(player.id);
        return { id: player.id, teamId: typeof player.team === 'object' ? player.team?.id : player.team,
          pos: vector(disc?.pos), speed: vector(disc?.speed), radius: disc?.radius ?? 15 };
      }),
  };
}

module.exports = { captureRefereeSnapshot };
