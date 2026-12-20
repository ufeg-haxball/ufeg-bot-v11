module.exports = Object.freeze({
  enabled: true,
  ticksPerSecond: 60,
  initialAttempts: 5,
  // Current penalty stadiums own ball motion, timeout and success/miss goals.
  mapManaged: true,
  // Timing/geometry below is retained for legacy scripted stadiums.
  // mapManaged stadiums own their physical countdown and outcome goals.
  attemptSeconds: 10,
  // Briefly show each outcome before moving to the next taker.
  betweenAttemptsMs: 700,
  // Show the regulation result before opening the first penalty stadium.
  startDelayMs: 1500,
  mapTransitionMs: 100,
  // Keep the chat warning readable, then reload the same attempt immediately.
  retryPauseSeconds: 1,
  ballDiscId: 0,
  goalLineX: 465.4473304434928,
  goalHalfWidth: 130,
  goalMouthX: 420,
  missDiscColor: 0xfffff1,
  missDiscSpeed: 2,
  reboundSegmentColor: 0x123456,
  missScoreTimeoutSeconds: 3,
  pitchHalfHeight: 750,
  takerPosition: Object.freeze({ x: -75, y: 0 }),
  keeperPosition: Object.freeze({ x: 420, y: 0 }),
});
