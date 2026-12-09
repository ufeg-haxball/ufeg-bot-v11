// Derive the opening colour and blink from the restart's playing-time counter.
// No wall-clock timer can drift in a pause or survive a taken/cancelled restart.
const defaultColors = require('../../../config/rules/throw-in.config').ballColors;
function createRestartBallWarningSystem({ getRoom, getRestart,
  getWinStreak = () => null, streakColor = 0xe0e0e0,
  colors = defaultColors, ballDiscId = 0 } = {}) {
  let tracked = null;
  let writingColor = false;
  function setColor(room, color) {
    // Hosted setters call operationReceived before applying the new colour.
    // Its warning callback must not attempt the same write (or cleanup) again.
    writingColor = true;
    try { room.setDiscProperties?.(ballDiscId, { color }); }
    finally { writingColor = false; }
  }
  function sameBall(record, room, ball) {
    return Boolean(record) && record.room === room && record.game === room?.gameState
      && record.stadium === room?.stadium && record.ball === ball;
  }
  function resetAll() {
    if (writingColor) return;
    const room = getRoom(), ball = room?.getBall?.() ?? room?.getDisc?.(ballDiscId);
    if (sameBall(tracked, room, ball) && ball.color !== tracked.normalColor) {
      setColor(room, tracked.normalColor);
    }
    tracked = null;
  }
  function sync() {
    if (writingColor) return;
    const room = getRoom(), ball = room?.getBall?.() ?? room?.getDisc?.(ballDiscId);
    if (tracked && !sameBall(tracked, room, ball)) tracked = null;
    const restart = getRestart();
    if (!ball || !restart || ![1, 2].includes(restart.teamId)) { resetAll(); return; }
    // The stadium is the normal ball's template, even when a throw-in or a
    // previous restart has already painted the live ball in a team colour.
    const normalColor = room?.stadium?.discs?.[ballDiscId]?.color
      ?? tracked?.normalColor ?? ball.color;
    if (!Number.isFinite(normalColor)) return;
    tracked = { room, game: room.gameState, stadium: room.stadium, ball, normalColor };
    const rate = restart.ticksPerSecond ?? 60;
    const remaining = restart.remainingTicks;
    const teamColor = restart.teamId === 1 ? colors.red : colors.blue;
    let color = normalColor;
    if (Number.isFinite(restart.elapsedTicks) && restart.elapsedTicks >= 0 && restart.elapsedTicks < rate) {
      const streak = getWinStreak();
      color = streak?.count > 0 && streak.teamId === restart.teamId ? streakColor : teamColor;
    } else if (remaining > 0 && remaining <= 5 * rate) {
      const halfSeconds = Math.floor((5 * rate - remaining) / Math.max(1, Math.round(0.5 * rate)));
      color = halfSeconds % 2 === 0 ? teamColor : normalColor;
    }
    if (ball.color !== color) setColor(room, color);
  }
  return { sync, resetAll };
}

module.exports = { createRestartBallWarningSystem };
