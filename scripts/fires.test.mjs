import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCsv, build, satStatus, STALE_H } from './fires.mjs';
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

test('fires: a satellite delivers only while its newest detection is under 12 h old; a silent one is warned about once a day for a week', () => {
  const H = 3600e3, t0 = Date.parse('2026-12-21T12:00:00Z'), row = t => [0, 0, 1, t, 'x', 1];
  // NOAA-21 fresh; NOAA-20 answers with yesterday's set again (newest 13 h old, still inside the 24 h); S-NPP empty with nothing on record
  const reads = { 1: [row(t0 - H), row(t0 - 5 * H)], 2: [row(t0 - 13 * H), row(t0 - 20 * H)], N: [] };
  const a = satStatus(null, reads, { 1: 2, 2: 2 }, t0);
  assert.deepEqual(a.sat, [['N', 0, null, 0], ['2', 2, t0 - 13 * H, 0], ['1', 2, t0 - H, 1]]);
  assert.deepEqual(a.notes.map(x => x.warn), [true, true]);   // S-NPP: once, as nothing is on record
  assert.match(a.notes[0].msg, /S-NPP: no detections, and none on record/); assert.match(a.notes[1].msg, /NOAA-20: no new detection for 13 h \(newest 2026-12-20 23:00 UTC; this read: 2 rows, none newer\)/);
  // an hour later the same answer: logged, no second warning; a day after the warning it is repeated; after a week only logged
  const b = satStatus(a.state, reads, { 1: 2, 2: 2 }, t0 + H); assert.deepEqual(b.notes.map(x => x.warn), [false, false]);
  const c = satStatus(b.state, { ...reads, 2: [] }, { 1: 2 }, t0 + 24 * H); assert.equal(c.notes.find(x => /NOAA-20/.test(x.msg)).warn, true);
  assert.match(c.notes.find(x => /NOAA-20/.test(x.msg)).msg, /this read: empty/); assert.deepEqual(c.sat[1], ['2', 0, t0 - 13 * H, 0]);
  const d = satStatus(c.state, { ...reads, 2: [] }, { 1: 2 }, t0 + 8 * 24 * H); assert.equal(d.notes.find(x => /NOAA-20/.test(x.msg)).warn, false);
  // it comes back: delivering again, the warning mark is cleared; a source that could not be read keeps its record
  const e = satStatus(d.state, { 1: null, 2: [row(t0 + 8 * 24 * H - H)], N: [] }, { 2: 1 }, t0 + 8 * 24 * H);
  assert.deepEqual(e.sat[1], ['2', 1, t0 + 8 * 24 * H - H, 1]); assert.equal(e.state[2].warned, undefined); assert.equal(e.state[1].newest, t0 - H);
  // just under the limit is still delivering
  assert.equal(satStatus(null, { 1: [row(t0 - STALE_H * H + 60e3)], 2: [], N: [] }, { 1: 1 }, t0).sat[2][3], 1);
});
