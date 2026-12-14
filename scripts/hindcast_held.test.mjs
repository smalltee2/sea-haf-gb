import test from 'node:test';
import assert from 'node:assert/strict';
import { parseArgs, parseArchive, axisStart, sampler, boxIndex, chunkRanges, sampleStations, loroRegions, fitBoth, predictions, METHODS } from './hindcast_held.mjs';
import { components, heldValue } from './held.mjs';

test('hindcast: arguments, archive CSV, time axis, sampler, box and chunks', () => {
  const a = parseArgs(['--work', '/tmp/x', '--bbox', '5,95,21,110', '--max-stations', '50']);
  assert.deepEqual(a.bbox, [5, 95, 21, 110]); assert.equal(a.maxStations, 50); assert.equal(a.stride, 1); assert.equal(a.stepH, 1); assert.throws(() => parseArgs([]));
  const g = parseArgs(['--work', '/tmp/x', '--global']); assert.deepEqual(g.bbox, [-60, -180, 75, 180]); assert.equal(g.stride, 2); assert.equal(g.stepH, 3); assert.equal(g.maxStations, 2000);
  assert.throws(() => parseArgs(['--work', '/tmp/x', '--stride', '1.5']));
  const csv = '"location_id","sensors_id","location","datetime","lat","lon","parameter","units","value"\r\n' +
    '1,2,"A","2026-12-01T08:00:00+07:00","13.7","100.5","pm25","µg/m³","41.5"\r\n1,3,"A","2026-12-01T08:00:00+07:00","13.7","100.5","pm10","µg/m³","60"\n';
  assert.deepEqual(parseArchive(csv), [[Date.UTC(2026, 11, 1, 1), 41.5]]);
  // GrADS days for 2026-12-01 00:30 UTC and the following steps, one wrong value in the middle; also 3 h apart
  const gd = t => t / 864e5 + 2 + 719162, t0 = Date.UTC(2026, 11, 1, 0, 30), ax = [0, 1, 2, 3].map(k => gd(t0 + k * 3600e3)); ax[2] = 5;
  assert.equal(axisStart(ax), t0); assert.equal(axisStart([0, 1, 2].map(k => gd(t0 + k * 3 * 3600e3)), 3 * 3600e3), t0);
  const F = { lat0: 0, lon0: 0, ny: 2, nx: 2, nt: 2, t0: 0, dt: 3600e3, data: Float32Array.from([1, 1, 1, 1, 3, 3, 3, 3]) };
  const s = sampler(F); assert.equal(s(0.1, 0.1, 1800e3), 2); assert.equal(s(0.1, 0.1, 7200e3), null);
  const s2 = sampler({ ...F, dlat: 0.5, dlon: 0.625 }); assert.equal(s2(0.4, 0.6, 0), 1); assert.equal(s2(0.6, 0.1, 0), null);
  const b = boxIndex([-11, 92, 28, 141]); assert.ok(b.j0 < b.j1 && b.i0 < b.i1 && b.j0 === Math.floor(79 / 0.25));
  const b2 = boxIndex([-11, 92, 28, 141], 0, 2); assert.equal((b2.j1 - b2.j0) % 2, 0); assert.equal(b2.ny, (b2.j1 - b2.j0) / 2 + 1);
  assert.deepEqual(chunkRanges(23, 1), [[0, 9], [10, 19], [20, 22]]); assert.deepEqual(chunkRanges(12, 3), [[0, 27], [30, 33]]);
  const st = [[0, 0, 1], [0, 0, 2], [0, 0, 3]]; assert.deepEqual(sampleStations(st, 3).map(x => x[2]).sort(), [1, 2, 3]); assert.deepEqual(sampleStations(st, 2), sampleStations(st, 2));
});

test('hindcast Layer 1: region labels, causal fit with no earlier runs, the nine forecasts', () => {
  const one = [1, 2, 3].map(k => ({ regN: 'Asia', regB: `1_${k}`, loc: k }));
  assert.equal(loroRegions(one).kind, '10° boxes'); assert.equal(loroRegions(one).rows[0].region, '1_1');
  const two = [...one, ...[4, 5, 6].map(k => ({ regN: 'Europe', regB: '5_1', loc: k }))]; assert.equal(loroRegions(two).kind, 'named regions');
  const none = fitBoth([]); assert.deepEqual(none.nat.w, [1, 1, 1, 1]); assert.equal(none.floor.pass, false);
  const c = components({ pm25: 40, dusmass25: 10, sssmass25: 0, so4smass: 4 });
  const p = predictions(40, c, [1, 1, 0.5, 1], [1.5, 1, 1, 1], { eul: 0.1, lag: -0.1, op: 0.2, lso: 0.05, uniNat: 0.3, uniFloor: null });
  assert.deepEqual(Object.keys(p), METHODS); assert.equal(p.M0, 40); assert.ok(Math.abs(p.P1_Nat - 35) < 1e-9); assert.ok(Math.abs(p.P1_Floor - (40 + 0.5 * c.carb)) < 1e-9);
  assert.equal(p.P3_HELD, heldValue(40, 0.2)); assert.equal(p.P3_HELD_LSO, heldValue(40, 0.05)); assert.equal(p.Uni_Nat, heldValue(35, 0.3));
  assert.equal(p.Uni_Floor, heldValue(p.P1_Floor, 0.05));   // no Layer-2 run of its own: the LSO adjustment on its base
  assert.ok(p.P3_Eul > 40 && p.P3_Lag < 40);
  const q = predictions(20, null, [1, 1, 0.5, 1], [1, 1, 1, 1], { lso: 0 }); assert.equal(q.P1_Nat, 20);
});
