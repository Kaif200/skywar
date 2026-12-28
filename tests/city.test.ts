import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cityPlan, cityTop, cellIndex } from '../src/city/cityPlan.ts';
import { collapse, DX, DY, opposite } from '../src/city/wfc.ts';
import { CITY, CITY_WEST } from '../src/environment/layout.ts';
import { seeded } from '../src/utils/math.ts';

test('wave function collapse respects its rules, repeats for a seed, and reports the impossible', () => {
  // Three colours: neighbours must differ by at most one step.
  const options = (seed: number) => ({
    width: 40, height: 40, tiles: 5, random: seeded(seed), weight: () => 1,
    fits: (a: number, b: number) => Math.abs(a - b) === 1,
  });
  const a = collapse(options(1))!;
  assert.deepEqual(a, collapse(options(1)));
  assert.notDeepEqual(a, collapse(options(2)));
  for (let y = 0; y < 40; y++)
    for (let x = 0; x < 39; x++) {
      assert.equal(Math.abs(a[y * 40 + x] - a[y * 40 + x + 1]), 1);
      assert.equal(Math.abs(a[x * 40 + y] - a[(x + 1) * 40 + y]), 1);
    }
  assert.equal(collapse({ width: 3, height: 3, tiles: 2, random: seeded(1), weight: () => 1, fits: () => false }), null);
});

const N = CITY.cells;
const plan = cityPlan();

test('streets: every road connects, blocks are rectangles, the network is one piece', () => {
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++) {
      const mask = plan.roads[y * N + x];
      for (let d = 0; d < 4 && mask; d++) {
        const nx = x + DX[d];
        const ny = y + DY[d];
        const neighbour = nx < 0 || ny < 0 || nx >= N || ny >= N ? 0 : plan.roads[ny * N + nx];
        assert.equal((mask >> d) & 1, (neighbour >> opposite(d)) & 1, `road ${x},${y} side ${d}`);
      }
    }
  let lots = 0;
  for (const b of plan.blocks) {
    assert.ok(b.w >= 3 && b.h >= 3 && b.w <= 6 && b.h <= 6);
    for (let j = 0; j < b.h; j++) for (let i = 0; i < b.w; i++) assert.equal(plan.roads[(b.y + j) * N + b.x + i], 0);
    lots += b.w * b.h;
  }
  assert.equal(lots, plan.roads.filter((m) => m === 0).length, 'blocks cover every lot exactly once');

  const seen = new Set([0]);
  const queue = [0];
  for (const c of queue)
    for (let d = 0; d < 4; d++)
      if ((plan.roads[c] >> d) & 1) {
        const n = c + DY[d] * N + DX[d];
        if (!seen.has(n)) {
          seen.add(n);
          queue.push(n);
        }
      }
  assert.equal(seen.size, plan.roads.filter((m) => m > 0).length);
});

test('buildings: stay off the roads, keep towers apart, and collide where they stand', () => {
  const boxes = plan.buildings.flat();
  assert.ok(plan.buildings.length > 1200, `${plan.buildings.length} buildings`);
  assert.ok(Math.max(...boxes.map((b) => b.top)) > 180, 'has a skyline');
  for (const b of boxes)
    for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      const c = cellIndex(b.x + (sx * b.w) / 2 * 0.999, b.z + (sz * b.d) / 2 * 0.999);
      assert.equal(plan.roads[c], 0);
      assert.ok(b.w > 0 && b.d > 0 && b.top > b.bottom);
    }
  const tower = boxes.reduce((a, b) => (b.style < 6 && b.top > a.top ? b : a), boxes[0]);
  assert.ok(cityTop(tower.x, tower.z) >= tower.top);
  assert.equal(cityTop(CITY_WEST + 11, CITY.z), CITY.height, 'the waterfront road is clear');
  assert.equal(cityTop(CITY_WEST - 1, CITY.z), -Infinity);
});
