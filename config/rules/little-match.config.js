// Geometry and restart distances for the 2080 x 1080 little-match pitch.
const field = { left: -1040, right: 1040, top: -540, bottom: 540,
  goalTop: -110, goalBottom: 110 };
const areas = {
  left: { minX: -1040, maxX: -720, minY: -340, maxY: 340 },
  right: { minX: 720, maxX: 1040, minY: -340, maxY: 340 },
};
const trackedPhases = ['match', 'little_match'];

module.exports = {
  redCardSpectatorSeconds: 60,
  throwIn: { trackedPhases, field, restartY: { top: -582, bottom: 582 },
    maxEntryOffsetX: 300, defenderBarrier: { topY: -400, bottomY: 400 } },
  corner: { trackedPhases, field,
    spots: { leftTop: { x: -1022, y: -516 }, leftBottom: { x: -1022, y: 516 },
      rightTop: { x: 1022, y: -516 }, rightBottom: { x: 1022, y: 516 } },
    exclusionArea: { radius: 270 } },
  goalKick: { trackedPhases, field,
    // Goal-kick exclusion extends behind each goal to the map's outer edge.
    // Foul and penalty decisions still use the pitch's penalty-area bounds.
    areas: { left: { ...areas.left, minX: -1160 }, right: { ...areas.right, maxX: 1160 } },
    spots: { leftTop: { x: -945, y: -140 }, leftBottom: { x: -945, y: 140 },
      rightTop: { x: 945, y: -140 }, rightBottom: { x: 945, y: 140 } } },
  freeKick: { field, trackedPhases, penaltyAreas: areas,
    goalLines: { left: { x: -1040, minY: -110, maxY: 110 },
      right: { x: 1040, minY: -110, maxY: 110 } },
    exclusionArea: { radius: 185, exclusiveDistance: 225, wallGap: 40 },
    wall: { firstBand: 75, secondBand: 150, thirdBand: 225,
      firstCount: 3, secondCount: 2, thirdCount: 1 },
    defensiveReset: { defenderInset: 120, defenderSpacing: 135 } },
  penalty: { sides: {
    left: { keeper: { x: -1040, y: 0 }, ball: { x: -830, y: 0 },
      taker: { x: -735, y: 0 }, area: areas.left },
    right: { keeper: { x: 1040, y: 0 }, ball: { x: 830, y: 0 },
      taker: { x: 735, y: 0 }, area: areas.right },
  } },
  referee: { field: { ...field, goalHalfWidth: 110 }, penaltyAreas: areas,
    positions: { enabled: false }, advantageProgressDistance: 50,
    advantagePassDistance: 52, advantageShotDistance: 560, dangerousDistance: 225 },
};
