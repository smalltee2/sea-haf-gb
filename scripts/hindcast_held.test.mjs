import test from 'node:test';
import assert from 'node:assert/strict';
import { parseArgs, parseArchive, axisStart, sampler, boxIndex } from './hindcast_held.mjs';

test('hindcast: arguments, archive CSV, time axis, sampler', () => {
  const a = parseArgs(['--work', '/tmp/x', '--bbox', '5,95,21,110', '--max-stations', '50']);
  assert.deepEqual(a.bbox, [5, 95, 21, 110]); assert.equal(a.maxStations, 50); assert.throws(() => parseArgs([]));
  const csv = '"location_id","sensors_id","location","datetime","lat","lon","parameter","units","value"\r\n' +
    '1,2,"A","2026-12-01T08:00:00+07:00","13.7","100.5","pm25","µg/m³","41.5"\r\n1,3,"A","2026-12-01T08:00:00+07:00","13.7","100.5","pm10","µg/m³","60"\n';
  assert.deepEqual(parseArchive(csv), [[Date.UTC(2026, 11, 1, 1), 41.5]]);
  // GrADS days for 2026-12-01 00:30 UTC and the following hours, one wrong value in the middle
  const g = t => t / 864e5 + 2 + 719162, t0 = Date.UTC(2026, 11, 1, 0, 30), ax = [0, 1, 2, 3].map(k => g(t0 + k * 3600e3)); ax[2] = 5;
  assert.equal(axisStart(ax), t0);
  const F = { lat0: 0, lon0: 0, ny: 2, nx: 2, nt: 2, t0: 0, dt: 3600e3, data: Float32Array.from([1, 1, 1, 1, 3, 3, 3, 3]) };
  const s = sampler(F); assert.equal(s(0.1, 0.1, 1800e3), 2); assert.equal(s(0.1, 0.1, 7200e3), null);
  const b = boxIndex([-11, 92, 28, 141]); assert.ok(b.j0 < b.j1 && b.i0 < b.i1 && b.j0 === Math.floor(79 / 0.25));
});
