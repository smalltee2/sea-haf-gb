import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCsv, build } from './fires.mjs';
import { tileOf } from './grid.mjs';

const CSV = `latitude,longitude,bright_ti4,scan,track,acq_date,acq_time,satellite,instrument,confidence,version,bright_ti5,frp,daynight
18.79,98.98,330.1,0.4,0.4,2026-12-15,0618,N,VIIRS,n,2.0NRT,290.1,5.2,D
18.80,98.99,331.1,0.4,0.4,2026-12-15,0618,N,VIIRS,l,2.0NRT,290.1,9.9,D
-3.2,-60.1,340.0,0.4,0.4,2026-12-14,1805,N,VIIRS,h,2.0NRT,295.0,12.3,N
10.0,20.0,340.0,0.4,0.4,2026-12-13,0005,N,VIIRS,h,2.0NRT,295.0,1.0,D
`;

test('FIRMS VIIRS CSV: low confidence dropped, time from date and hhmm', () => {
  const r = parseCsv(CSV, 'N');
  assert.equal(r.length, 3);
  assert.deepEqual(r[0], [18.79, 98.98, 5.2, Date.parse('2026-12-15T06:18:00Z'), 'N', 1]);
  assert.equal(r[1][5], 0);
  assert.throws(() => parseCsv('a,b\n1,2', 'N'));
});

test('fires: last 24 h only, 1° cells and 10° tiles of grid.mjs', () => {
  const now = Date.parse('2026-12-15T07:00:00Z'), { w, tiles } = build(parseCsv(CSV, 'N'), now);
  assert.equal(w.n, 2);                                 // the one of 13 Dec is older than 24 h
  assert.deepEqual(w.cells.find(c => c[0] === 18.5), [18.5, 98.5, 1, 5]);
  assert.deepEqual(w.cells.find(c => c[0] === -3.5), [-3.5, -60.5, 1, 12]);
  const [ty, tx] = tileOf(18.79, 98.98);
  assert.deepEqual(tiles.get(ty + '_' + tx), [[18.79, 98.98, 5.2, Date.parse('2026-12-15T06:18:00Z') / 60e3, 'N', 1]]);
  assert.equal(w.from, Date.parse('2026-12-14T18:05:00Z'));
});
