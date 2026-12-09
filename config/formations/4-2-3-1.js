const slot = (key, role, x, y, kickoffX, kickoffY) => Object.freeze({
  key, role, position: Object.freeze({ x, y }),
  kickoffPosition: Object.freeze({ x: kickoffX, y: kickoffY }),
});

// These markers match the owner's V11 formation map. Kickoff coordinates
// belong to the 3200 x 1800 match pitch, independently of marker geometry.
const red = Object.freeze([
  slot('st', 'forward', -373, -121, -280, 0),
  slot('ml', 'midfielder', -463, -66, -440, -620),
  slot('mc', 'midfielder', -373, -46, -480, 0),
  slot('mr', 'midfielder', -283, -66, -440, 620),
  slot('dl', 'defender', -478, 79, -1020, -640),
  slot('dr', 'defender', -268, 79, -1020, 640),
  slot('gk', 'goalkeeper', -373, 159, -1550, 0),
  slot('dml', 'midfielder', -423, 24, -780, -250),
  slot('dmr', 'midfielder', -323, 24, -780, 250),
  slot('dcl', 'defender', -408, 99, -1220, -230),
  slot('dcr', 'defender', -338, 99, -1220, 230),
]);

module.exports = Object.freeze({
  id: '4-2-3-1', name: '4-2-3-1',
  outfield: Object.freeze({ defenders: 4, midfielders: 5, forwards: 1 }),
  teams: Object.freeze({
    1: red,
    // Both selection diagrams face up; match teams attack opposite goals.
    2: Object.freeze(red.map(s => slot(s.key, s.role, s.position.x + 749, s.position.y + 1,
      -s.kickoffPosition.x, s.kickoffPosition.y === 0 ? 0 : -s.kickoffPosition.y))),
  }),
  // Season Best 11 display positions, outside team selection.
  bestEleven: Object.freeze(red.map(s => Object.freeze({
    key: s.key, role: s.role,
    position: Object.freeze({ x: s.position.x + 373, y: s.position.y + 1 }),
  }))),
});
