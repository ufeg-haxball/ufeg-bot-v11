// Only suppress insignificant changes on a non-colliding decoration. Compare the
// CURRENT native disc, not the last submitted values: the engine may have
// moved/reset it since the previous event. Never defer, merge or mutate state.
const vectors = { x: ['pos','x'], y: ['pos','y'], xspeed: ['speed','x'],
  yspeed: ['speed','y'], xgravity: ['gravity','x'], ygravity: ['gravity','y'] };
const floatFields = new Set(['radius','invMass','bCoeff','damping']);
const integerFields = new Set(['color','cMask','cGroup']);
const visualTolerance = { x: 0.05, y: 0.05, xspeed: 0.005, yspeed: 0.005 };
function writeVisualDisc(room, id, properties, { exact = false } = {}) {
  const disc = room?.getDisc?.(id);
  if (disc?.radius === 0 && disc.invMass === 0 && disc.cMask === 0 && disc.cGroup === 0) {
    let unchanged = true;
    for (const key of Object.keys(properties)) {
      const pair = vectors[key];
      // EventFactory.setDiscProperties in node-haxball 2.3.1 encodes these
      // numeric fields as Float32 BEFORE applying them on either peer. This
      // stays the comparison basis before applying a visual tolerance.
      const floating = pair || floatFields.has(key);
      const known = floating || integerFields.has(key);
      const value = pair ? disc[pair[0]]?.[pair[1]] : disc[key === 'bCoeff' ? 'bCoef' : key];
      const requested = floating && typeof properties[key] === 'number'
        ? Math.fround(properties[key]) : properties[key];
      const tolerance = exact ? 0 : visualTolerance[key] ?? 0;
      const equal = tolerance > 0 ? Number.isFinite(value) && Math.abs(value - requested) <= tolerance
        : Object.is(value, requested);
      if (!known || !Number.isFinite(requested) || !equal) { unchanged = false; break; }
    }
    if (unchanged) return false;
  }
  room?.setDiscProperties?.(id, properties);
  return true;
}
module.exports = { writeVisualDisc };
