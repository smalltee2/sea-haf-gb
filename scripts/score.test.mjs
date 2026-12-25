import test from 'node:test';
import assert from 'node:assert/strict';
import { stepAt, weightsAt, leadDay, pairRows } from './pairs.mjs';
import { score, regionName, availability, dropouts } from './score.mjs';
import { NGRID, encode } from './grid.mjs';

const H = 3600e3, r0 = Date.UTC(2026, 11, 13);
const times = Array.from({ length: 41 }, (_, k) => r0 - 1.5 * H + 3 * H * k);   // 22:30 the day before, then every 3 h

test('pairs: nearest 3-h mean and lead day', () => {
  assert.equal(stepAt(times, r0 - 1.5 * H), 0);
  assert.equal(stepAt(times, r0 + 0.5 * H), 1);          // 00:30 is nearer 01:30 than 22:30
  assert.equal(stepAt(times, r0 - 4 * H), -1);           // before the run
  assert.equal(leadDay('20261213', r0 + 5 * H), 0);
  assert.equal(leadDay('20261213', r0 + 30 * H), 1);
  assert.equal(leadDay('20261213', r0 - H), -1);
});

test('pairs: hourly runs are interpolated in time to the middle of the station hour', () => {
  const th = Array.from({ length: 243 }, (_, k) => r0 + (k - 2) * H);
  assert.deepEqual(weightsAt(th, r0 + 9.5 * H), [[11, 0.5], [12, 0.5]]);     // 09:30: the values at 09 and 10 UTC
  assert.deepEqual(weightsAt(th, r0), [[2, 1]]);
  assert.equal(weightsAt(th, r0 - 3 * H), null); assert.equal(weightsAt(th, r0 + 240.5 * H), null);
  assert.deepEqual(weightsAt(times, r0 + 0.5 * H), [[1, 1]]);                // 3-h means: the nearest, as before
  const mk = v => new Uint8Array(NGRID.ny * NGRID.nx).fill(encode(v));
  const [line] = pairRows([[13.75, 100.5, 30, (r0 + 10 * H) / 60e3, 7]], [{ run: '20261213', times: th, maps: k => mk(k === 11 ? 20 : 40) }]);
  assert.ok(Math.abs(line.split(',')[5] - 30) < 1.2, line);                    // the mean of 20 (09 UTC) and 40 (10 UTC)
});

test('pairs: a station value beside each run at its lead day; nothing when no run covers it', () => {
  const mk = v => new Uint8Array(NGRID.ny * NGRID.nx).fill(encode(v));   // uniform maps: the interpolated value is the map's
  const runs = [{ run: '20261213', times, maps: () => mk(40) },
    { run: '20261212', times: times.map(t => t - 864e5), maps: () => mk(60) }];
  const t = r0 + 10 * H;                                  // 10:00 UTC on the 13th: day 1 of the 13th run, day 2 of the 12th
  const [line] = pairRows([[13.75, 100.5, 55.5, t / 60e3, 99]], runs), c = line.split(',');
  assert.equal(c[0], '2026-12-13T10:00Z'); assert.equal(c[1], '99'); assert.equal(+c[4], 55.5);
  assert.ok(Math.abs(c[5] - 40) < 1.6 && Math.abs(c[6] - 60) < 2, line); assert.equal(c[7], '');
  assert.equal(pairRows([[13.75, 100.5, 50, (r0 + 40 * 864e5) / 60e3, 1]], runs).length, 0);
});

test('score: bias, RMSE, duplicates once, daily high days need 18 hours', () => {
  const head = 't,loc,lat,lon,obs,d0,d1,d2,d3,d4\n', rows = [];
  for (let h = 0; h < 24; h++) rows.push(`2026-12-13T${String(h).padStart(2, '0')}:00Z,1,13.7,100.5,40,50,,,,`);   // SE Asia: high day, caught
  for (let h = 0; h < 24; h++) rows.push(`2026-12-13T${String(h).padStart(2, '0')}:00Z,2,48.8,2.3,10,40,,,,`);    // Europe: false alarm
  for (let h = 0; h < 10; h++) rows.push(`2026-12-13T${String(h).padStart(2, '0')}:00Z,3,40.7,-74,80,10,,,,`);    // too few hours
  const txt = head + rows.join('\n') + '\n', s = score([txt, txt]);
  assert.equal(s.pairs, 58);
  const w = s.hourly.World[0]; assert.equal(w.n, 58); assert.equal(w.stations, 3);
  assert.equal(s.hourly['Southeast Asia'][0].bias, 10); assert.equal(s.hourly['Europe'][0].rmse, 30);
  const d = s.daily.World[0]; assert.equal(d.n, 2); assert.equal(d.hit, 1); assert.equal(d.fa, 1); assert.equal(d.miss, 0);
  assert.equal(d.pod, 1); assert.equal(d.far, 0.5); assert.equal(s.hourly.World[1], null);
  assert.equal(regionName(-33.9, 151.2), 'Oceania'); assert.equal(regionName(39.9, 116.4), 'East Asia'); assert.equal(regionName(28.6, 77.2), 'South Asia');
});

test('score: lead day by hours after the run was available; the run first seen in the first log takes the median delay', () => {
  const head = 't,loc,lat,lon,obs,b0,b1,b2,b3,b4,b5,b6,b7,b8,b9\n', row = (t, b) => `${t},1,13.7,100.5,40,${b.join(',')}`;
  const pad = a => [...a, ...Array(10 - a.length).fill('')];
  // log of 13 Dec 13 UTC: the run of the 12th (day 2 of it) is already out; the 13th's appears in the log of 14 UTC (built 13-14 UTC)
  const f = ['pairs-20261213-13.csv.gz', 'pairs-20261213-14.csv.gz', 'pairs-20261214-14.csv.gz'];
  const t = [head + row('2026-12-13T13:00Z', pad(['', 50])) + '\n',
    head + row('2026-12-13T14:00Z', pad([45, 50])) + '\n',
    head + row('2026-12-14T14:00Z', pad([60, 70, 80])) + '\n' + row('2026-12-14T15:00Z', pad([60, 70, 80])) + '\n'];
  const A = availability(f, t), r13 = Date.UTC(2026, 11, 13), r12 = Date.UTC(2026, 11, 12);
  assert.equal(A.get(r13), r13 + 15 * H);                       // end of the 14 UTC hour
  assert.equal(A.get(r12), r12 + 15 * H);                       // first seen in the first log: the median delay (15 h)
  const s = score(t, 10, A), w = s.hourly.World;
  // 13 Dec 13:00Z / 14:00Z: the 12th run at 22 h / 23 h (day 1); the 13th was not out yet at 14:00Z (h = -1, not scored)
  // 14 Dec 14:00Z / 15:00Z: the 14th run not out (h = -1 / 0), the 13th at 23 h / 24 h (day 1), the 12th at 47 h / 48 h (day 2)
  assert.equal(w[0].n, 4); assert.equal(w[1].n, 2); assert.equal(w[2], null);
  const old = score(t); assert.equal(old.hourly.World[0].n, 3); assert.equal(old.hourly.World[1].n, 4); assert.equal(old.hourly.World[2].n, 2);
  // daily windows: 18 hourly values in hours 1-24 after availability make a station-day, whatever the UTC calendar day (the
  // column is the calendar day of t - 30 min: 00:00Z of the 14th is still day 1 of the 13th run)
  const rows = Array.from({ length: 20 }, (_, k) => row(new Date(r13 + (16 + k) * H).toISOString().slice(0, 16) + 'Z', pad([k < 9 ? 50 : '', k < 9 ? '' : 50])));
  const fd = ['pairs-20261213-14.csv.gz', 'pairs-20261214-12.csv.gz'], td = [head + row('2026-12-13T14:00Z', pad([45])) + '\n', head + rows.join('\n') + '\n'];
  const sd = score(td, 10, availability(fd, td)); assert.equal(sd.daily.World[0].n, 1); assert.equal(score(td).daily.World, undefined);   // by UTC calendar day: 9 and 11 hours, no station-day
});

test('dropouts: a 10° box with fewer than half its usual stations of the same hours, and only then', () => {
  const end = Date.UTC(2026, 11, 24, 21), iso = t => new Date(t).toISOString().slice(0, 16) + 'Z', rows = [];
  const put = (loc, lat, lon, hoursBefore) => rows.push(`${iso(end - hoursBefore * H)},${loc},${lat},${lon},10,12`);
  for (let d = 0; d <= 4; d++) for (let h = 3; h < 9; h += 2) {
    for (let i = 0; i < 30; i++) if (d > 0 || i < 5) put('in' + i, 22 + i / 10, 77, d * 24 + h);       // India: 30 stations, 5 left in the newest window
    for (let i = 0; i < 30; i++) if (d > 0 || i < 16) put('th' + i, 14 + i / 10, 100, d * 24 + h);     // 16 of 30: more than half
    for (let i = 0; i < 10; i++) if (d > 0) put('nz' + i, -44, 172 + i / 10, d * 24 + h);               // 10 stations, all out: too few to judge
    if (d > 0) for (let i = 0; i < 25; i++) put('au' + i, -33, 151 + i / 100, d * 24 + 14);            // reports at other hours of the day only
  }
  const text = 't,loc,lat,lon,obs,b0\n' + rows.join('\n') + '\n';
  assert.deepEqual(dropouts([text], end), [{ lat: 20, lon: 70, region: 'South Asia', now: 5, usual: 30 }]);
  // the hours newer than 3 h before the end are not counted (they are still arriving)
  assert.deepEqual(dropouts([text + Array.from({ length: 30 }, (_, i) => `${iso(end - H)},in${i},${22 + i / 10},77,10,12`).join('\n')], end).map(d => d.now), [5]);
  // logs shorter than the 3 days before: no verdict
  assert.deepEqual(dropouts(['t,loc,lat,lon,obs,b0\n' + rows.filter(r => r >= iso(end - 40 * H)).join('\n')], end), []);
});
