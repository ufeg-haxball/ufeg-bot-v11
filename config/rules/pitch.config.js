// Painted touchlines and goalposts in assets/maps/match/ufeg-real-soccer.hbs.
// Background size includes the outside apron and is not the playing area.
module.exports = Object.freeze({
  field: Object.freeze({ left: -1600, right: 1600, top: -900, bottom: 900,
    goalTop: -160, goalBottom: 160, goalHalfWidth: 160 }),
  penaltyAreas: Object.freeze({
    left: Object.freeze({ minX: -1740, maxX: -1120, minY: -550, maxY: 550 }),
    right: Object.freeze({ minX: 1120, maxX: 1740, minY: -550, maxY: 550 }),
  }),
  penaltySpots: Object.freeze({
    left: Object.freeze({ x: -1295, y: 0 }),
    right: Object.freeze({ x: 1295, y: 0 }),
  }),
  goalkeeperSpots: Object.freeze({
    left: Object.freeze({ x: -1600, y: 0 }),
    right: Object.freeze({ x: 1600, y: 0 }),
  }),
});
