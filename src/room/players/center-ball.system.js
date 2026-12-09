// Wall-clock timeout: paused games do not emit ticks. Bind the request to the
// current game so an old timeout cannot move a new match's ball.
function createCenterBallSystem({ getRoom, getCurrentMapType, isClosed = () => false,
  resetBall, scheduleTimeout = setTimeout, cancelTimeout = clearTimeout } = {}) {
  let pending = null, closed = false;
  function allowed(room) {
    return !closed && !isClosed() && ['match', 'little_match'].includes(getCurrentMapType())
      && room?.gameState && [0, 1].includes(room.gameState.state);
  }
  function cancel() {
    const request = pending; pending = null;
    if (request?.timer != null) cancelTimeout(request.timer);
  }
  return {
    request() {
      const room = getRoom();
      if (!allowed(room)) return 'unavailable';
      if (pending) return 'pending';
      const request = { room, game: room.gameState, stadium: room.stadium, phase: getCurrentMapType(), timer: null };
      pending = request;
      request.timer = scheduleTimeout(() => {
        if (pending !== request) return;
        pending = null;
        if (getRoom() !== room || room.gameState !== request.game || room.stadium !== request.stadium
          || getCurrentMapType() !== request.phase || !allowed(room)) return;
        resetBall(room);
      }, 5000);
      request.timer?.unref?.();
      return 'scheduled';
    },
    cancel,
    isPending: () => pending != null,
    finalize() { closed = true; cancel(); },
  };
}

module.exports = { createCenterBallSystem };
