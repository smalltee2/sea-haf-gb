import test from 'node:test';
import assert from 'node:assert/strict';
import { stepAt, weightsAt, leadDay, pairRows } from './pairs.mjs';
import { score, regionName } from './score.mjs';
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
