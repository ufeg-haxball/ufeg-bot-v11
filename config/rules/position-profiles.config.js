// Normalized by pitch half-length / half-width, in the attacking direction.
// x and lane are moving targets, not fixed kickoff locations. Centre-backs
// share their whole defensive width; fullbacks and wingers retain their lanes.
module.exports = Object.freeze({
  gk: { x: -0.92, lane: 0, depth: 0.24, width: 0.36 },
  dcl: { x: -0.58, lane: 0, depth: 0.52, width: 1 },
  dcr: { x: -0.58, lane: 0, depth: 0.52, width: 1 },
  dl: { x: -0.40, lane: -0.65, depth: 0.64, width: 0.48 },
  dr: { x: -0.40, lane: 0.65, depth: 0.64, width: 0.48 },
  dml: { x: -0.12, lane: -0.25, depth: 0.64, width: 0.68 },
  dmr: { x: -0.12, lane: 0.25, depth: 0.64, width: 0.68 },
  mc: { x: 0.28, lane: 0, depth: 0.64, width: 0.78 },
  ml: { x: 0.38, lane: -0.68, depth: 0.66, width: 0.48 },
  mr: { x: 0.38, lane: 0.68, depth: 0.66, width: 0.48 },
  st: { x: 0.63, lane: 0, depth: 0.60, width: 0.80 },
});
