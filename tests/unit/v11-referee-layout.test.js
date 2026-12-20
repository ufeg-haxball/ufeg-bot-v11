const test = require('node:test');
const assert = require('node:assert/strict');
const { wall } = require('../../src/football/rules/wall-layout');
const { distanceToRectangle } = require('../../src/football/rules/free-kick.system');

test('wall sweep across both pitches and attacking directions', () => {
  let cases = 0;
  for (const cfg of [require('../../config/rules/free-kick.config'), require('../../config/rules/little-match.config').freeKick]) {
    const c = { L: cfg.field.right, W: cfg.field.bottom, R: cfg.exclusionArea.radius, gap: cfg.exclusionArea.wallGap };
    const box = cfg.penaltyAreas.right;
    for (const s of [1, -1]) {
      const team = s === 1 ? 1 : 2;
      const players = Array.from({ length: 7 }, (_, i) => ({
        id: i, team: 3-team, x: 0, y: i*30, keeper: i === 0, r: 14 + i%3,
      }));
      for (let x = box.minX - cfg.wall.thirdBand; x < c.L; x += 37) {
        for (let y = -c.W; y <= c.W; y += 41) {
          const d = distanceToRectangle({ x, y }, box);
          if (!d || d > cfg.wall.thirdBand) continue;
          const count = d <= cfg.wall.firstBand ? cfg.wall.firstCount
            : d <= cfg.wall.secondBand ? cfg.wall.secondCount : cfg.wall.thirdCount;
          const row = wall(c, { x: s*x, y }, team, players, count);
          cases++;
          assert.equal(row.length, count);
          for (const [i, p] of row.entries()) {
            assert.notEqual(p.id, 0);
            assert.ok(Math.hypot(p.x-s*x,p.y-y) >= c.R+p.r+0.49);
            assert.ok(Math.abs(p.x)+p.r <= c.L && Math.abs(p.y)+p.r <= c.W);
            if (!i) continue;
            const dx = p.x-row[i-1].x, dy = p.y-row[i-1].y;
            assert.ok(Math.abs(dx*s*(c.L-x)-dy*y) < 1e-6);
            assert.ok(Math.hypot(dx,dy) >= p.r+row[i-1].r+0.99);
          }
        }
      }
    }
  }
  assert.equal(cases, 1840);
});
