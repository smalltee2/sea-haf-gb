import test from 'node:test';
import assert from 'node:assert/strict';
import { suspects, spikeHours, stuckHours, stuckNow, newestDay, dropSuspects as dropS, neighbours, badPosition, placesOf } from './qc.mjs';
import { score } from './score.mjs';
import { toRegions } from './stations.mjs';

const head = 't,loc,lat,lon,obs,b0,b1,b2,b3,b4,b5,b6,b7,b8,b9\n';
// hourly rows of one station: days 'YYYY-MM-DD' list, value per day (function of the day index), 24 reports a day
const rows = (loc, lat, lon, days, val) => days.flatMap((d, k) => Array.from({ length: 24 }, (_, h) => `${d}T${String(h).padStart(2, '0')}:00Z,${loc},${lat},${lon},${val(k)},,20,,,,,,,,`));
const D = ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18'];

test('qc: a station far above its neighbours on 3 of 7 days is suspect from the third day; high values its neighbours share are not', () => {
  const town = [[1, 0, 0], [2, 0.05, 0], [3, 0, 0.05], [4, 0.05, 0.05]];   // about 5 km apart
  const lines = [...town.flatMap(([i, a, o]) => rows(i, 33.5 + a, -101.8 + o, D, () => 8)), ...rows(9, 33.52, -101.82, D, () => 140)];
  // a polluted city: every station high, one twice its neighbours (a factor below 3): not suspect
  lines.push(...[[11, 0, 0], [12, 0.05, 0], [13, 0, 0.05], [14, 0.05, 0.05]].flatMap(([i, a, o]) => rows(i, 42.87 + a, 74.6 + o, D, () => 170)), ...rows(15, 42.9, 74.62, D, () => 340));
  const s = suspects([head + lines.join('\n') + '\n']);
  assert.deepEqual([...s.keys()], ['9']);
  assert.equal(s.get('9').has('2026-12-15'), false); assert.equal(s.get('9').get('2026-12-16'), 'h'); assert.equal(s.get('9').get('2026-12-18'), 'h');
});

test('qc: a one-day jump far above the neighbours and its own other days is suspect that day only; a shared episode, a steady high station and a one-day drop are not', () => {
  const D7 = ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20', '2026-12-21'];
  const town = (id0, la, lo, val) => [[0, 0, 0], [1, 0.05, 0], [2, 0, 0.05], [3, 0.05, 0.05]].flatMap(([i, a, o]) => rows(id0 + i, la + a, lo + o, D7, val));
  const lines = [...town(1, 52.2, 0.1, () => 6), ...rows(9, 52.18, 0.22, D7, k => (k === 6 ? 279 : 0))];           // OpenAQ 4019582, 20 Dec 2026
  lines.push(...town(11, 28.6, 77.2, k => (k === 6 ? 300 : 20)), ...rows(19, 28.62, 77.22, D7, k => (k === 6 ? 400 : 15)));  // an episode the neighbours share
  lines.push(...town(21, 50.6, 13.8, () => 2), ...rows(29, 50.62, 13.82, D7.slice(0, 2), () => 70));                // high on both of its 2 days: no jump
  lines.push(...town(31, 43.2, 76.9, () => 96), ...rows(39, 43.22, 76.92, D7, k => (k === 5 ? 5 : 60)));           // one day far lower: not this rule
  lines.push(...town(41, 44.9, -123, () => 2), ...rows(49, 44.92, -123.02, D7, k => (k === 6 ? 45 : 5)));          // 9 times its own days but under 50 µg/m³ above
  const s = suspects([head + lines.join('\n') + '\n']);
  assert.deepEqual([...s.keys()], ['9']); assert.deepEqual([...s.get('9')], [['2026-12-20', 'j']]);
  // a fault that lasts: the jump rule takes its first two days, the 3-day rule the third
  const s3 = suspects([head + [...town(1, 52.2, 0.1, () => 6), ...rows(9, 52.18, 0.22, D7, k => (k >= 5 ? 279 : 0))].join('\n') + '\n']);
  assert.deepEqual([...s3.get('9')], [['2026-12-19', 'j'], ['2026-12-20', 'j'], ['2026-12-21', 'h']]);
});

test('qc: stuck at 0-1 while the neighbours read above 30 is suspect at once; a clean place reading 0 is not', () => {
  const nb = [[1, 0, 0], [2, 0.05, 0], [3, 0, 0.05]], lines = [];
  lines.push(...nb.flatMap(([i, a, o]) => rows(i, 43.2 + a, 76.9 + o, D, () => 60)), ...rows(5, 43.22, 76.92, D, k => (k < 3 ? 40 : 0.2)));
  lines.push(...nb.flatMap(([i, a, o]) => rows(10 + i, 64 + a, -21 + o, D, () => 0.5)), ...rows(20, 64.02, -21.02, D, () => 0));
  const s = suspects([head + lines.join('\n') + '\n']);
  assert.deepEqual([...s.keys()], ['5']); assert.equal(s.get('5').get('2026-12-17'), 'z'); assert.equal(s.get('5').has('2026-12-16'), false);
});

test('qc: impossible positions: (0, 0) and latitude and longitude swapped into Antarctica; a real Antarctic station is kept', () => {
  const places = placesOf('Valdosta\t\tUS\t30.83\t-83.28\t\t\nBangkok\t\tTH\t13.75\t100.5\t\t\n');
  assert.equal(badPosition(-83.2253, 30.8893, places), true);    // OpenAQ 3349927: Valdosta, Georgia
  assert.equal(badPosition(-65.2451, -64.2579, places), false);  // Vernadsky station
  assert.equal(badPosition(0, 0, places), true); assert.equal(badPosition(13.75, 100.5, places), false);
  const s = suspects([head + rows(7, -83.2253, 30.8893, D.slice(0, 1), () => 20).join('\n') + '\n'], places);
  assert.equal(s.get('7').get('2026-12-14'), 'p');
});

test('qc: neighbours within 50 km, the same site (under 0.2 km) excluded, across the date line', () => {
  const nb = neighbours(new Map([['a', [10, 179.9]], ['b', [10, -179.9]], ['c', [10, 179.9005]], ['d', [10.6, 179.9]]]));
  assert.deepEqual(nb.get('a'), ['b']); assert.deepEqual(nb.get('d'), []);
});

test('qc: the scores leave the suspect station-days out; the station files mark the suspects', () => {
  const txt = head + [...rows(1, 10, 10, D.slice(0, 1), () => 30), ...rows(2, 20, 20, D.slice(0, 1), () => 30)].join('\n') + '\n';
  const all = score([txt]), cut = score([txt], 10, null, new Map([['2', new Map([['2026-12-14', 'h']])]]));
  assert.equal(all.pairs, 48); assert.equal(cut.pairs, 24); assert.equal(cut.skipped, 24); assert.equal(cut.hourly.World[1].stations, 1);
  const m = (id, v) => ({ datetime: { utc: new Date(Date.UTC(2026, 11, 19, 7)).toISOString() }, value: v, coordinates: { latitude: 33.5, longitude: -101.8 }, locationsId: id });
  const R = [...toRegions([m(1, 8), m(2, 140)], Date.UTC(2026, 11, 19, 8), { 2: 'h' }).values()][0];
  assert.equal(R.find(r => r[4] === 1).length, 5); assert.equal(R.find(r => r[4] === 2)[5], 'h');
});

test('qc: dropSuspects leaves out exactly the rows of the suspect station-days', async () => {
  const { dropSuspects } = await import('./qc.mjs');
  const txt = 't,loc,lat,lon,obs,b0\n2026-12-14T01:00Z,a,1,1,10,9\n2026-12-14T02:00Z,b,1,1,11,9\n2026-12-15T01:00Z,a,1,1,12,9\n';
  const sus = new Map([['a', new Map([['2026-12-14', 'h']])]]), d = dropSuspects([txt], [], sus);
  assert.equal(d.dropped, 1); assert.equal(d.stationDays, 1);
  assert.equal(d.texts[0], 't,loc,lat,lon,obs,b0\n2026-12-14T02:00Z,b,1,1,11,9\n2026-12-15T01:00Z,a,1,1,12,9\n');
});

test('qc: spike hours are left out only at a station with a suspect day within 7 days; a spike the neighbours share stays', () => {
  const D8 = ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20', '2026-12-21'];
  const hr = (loc, lat, lon, val) => D8.flatMap((d, k) => Array.from({ length: 24 }, (_, h) => `${d}T${String(h).padStart(2, '0')}:00Z,${loc},${lat},${lon},${val(k, h)},9`));
  const town = (id0, la, lo, val) => [[0, 0, 0], [1, 0.05, 0], [2, 0, 0.05], [3, 0.05, 0.05]].flatMap(([i, a, o]) => hr(id0 + i, la + a, lo + o, val));
  const spike = (k, h) => k === 7 && h >= 16 && h < 20;
  const lines = [...town(1, 52.2, 0.1, () => 6), ...hr(9, 52.18, 0.22, (k, h) => (k === 6 ? 279 : spike(k, h) ? 350 : 0)),   // faulty on 20 Dec (j), 4 h on 21 Dec: OpenAQ 4019582
    ...hr(8, 52.22, 0.2, (k, h) => (spike(k, h) ? 350 : 5)),                                                             // the same spike, never found faulty: kept
    ...town(11, 28.6, 77.2, (k, h) => (spike(k, h) ? 300 : 6)), ...hr(19, 28.62, 77.22, (k, h) => (k === 6 ? 279 : spike(k, h) ? 350 : 0))];   // its neighbours rise too: kept
  const txt = head + lines.join('\n') + '\n', sus = suspects([txt]), S = spikeHours([txt], sus);
  assert.deepEqual([...sus.keys()].sort(), ['19', '9']);
  assert.deepEqual([...S].sort(), [16, 17, 18, 19].map(h => `9|2026-12-21T${h}:00Z`));
  const only = d => { const m = new Map([['9', new Map([[d, 'h']])]]); return spikeHours([txt], m, undefined, m).size; };
  assert.equal(only('2026-12-12'), 0); assert.equal(only('2026-12-13'), 24); assert.equal(only('2026-12-14'), 28);   // 20 Dec is 8, 7 and 6 days after, 21 Dec one more
  const d = dropS([txt]); assert.equal(d.hours, 24 * 2 + 4); assert.equal(d.dropped, 24 * 2 + 4);   // the 279 of the two faulty days repeats 24 times: stuck as well
  const a = score([txt], 10, null, sus), b = score([txt], 10, null, sus, S); assert.equal(a.pairs - b.pairs, 4); assert.equal(b.skipped, d.dropped);
});

test('qc: a fault seen only on the running day does not start the spike rule; once the day is complete it does', () => {
  const D8 = ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20'];
  const hr = (loc, lat, lon, days, val) => days.flatMap((d, k) => Array.from({ length: 24 }, (_, h) => `${d}T${String(h).padStart(2, '0')}:00Z,${loc},${lat},${lon},${val(k, h)},9`));
  const mk = days => head + [...[[1, 0, 0], [2, 0.05, 0], [3, 0, 0.05]].flatMap(([i, a, o]) => hr(i, 52.2 + a, 0.1 + o, days, () => 6)), ...hr(9, 52.18, 0.22, days, (k, h) => (k === 6 ? 279 : k === 4 && h < 3 ? 350 : 0))].join('\n') + '\n';
  const run = mk(D8), full = mk([...D8, '2026-12-21']);
  assert.equal(suspects([run]).get('9').get('2026-12-20'), 'j'); assert.equal(spikeHours([run], suspects([run])).size, 0);
  assert.deepEqual([...spikeHours([full], suspects([full]))].sort(), ['00', '01', '02'].map(h => `9|2026-12-18T${h}:00Z`));
  assert.equal(newestDay([run, head]), '2026-12-20');
});

test('qc: 12 equal reports in a row above 100 are stuck, also with no neighbours and across log files; 11, a change in between, 100 or less, or a gap over 24 h are not', () => {
  const at = h => new Date(Date.UTC(2026, 11, 21, h)).toISOString().slice(0, 16) + 'Z', row = (loc, h, v) => `${at(h)},${loc},16.7,-96.87,${v},3`, seq = (loc, vals) => vals.map((v, h) => row(loc, h, v));
  const n = (k, v) => Array(k).fill(v);
  const A = seq('a', [50, ...n(12, 987), 40]), rest = [...seq('b', n(11, 987)), ...seq('c', [...n(6, 300), 301, ...n(6, 300)]), ...seq('d', n(30, 100)), ...n(12, 0).map((_, k) => row('e', k < 6 ? k : k + 30, 400))];
  const S = stuckHours([head + [...A.slice(0, 7), ...rest].join('\n') + '\n', head + [...A.slice(5), ''].join('\n')]);
  assert.deepEqual([...S].sort(), Array.from({ length: 12 }, (_, k) => 'a|' + at(k + 1)).sort());
  const d = dropS([head + [...A, ...rest].join('\n') + '\n']); assert.equal(d.hours, 12); assert.equal(d.dropped, 12);
});

test('qc: a station is marked stuck only while its newest report is the stuck value; a day mark comes first', () => {
  const at = h => new Date(Date.UTC(2026, 11, 21, h)).toISOString().slice(0, 16) + 'Z', seq = (loc, vals) => vals.map((v, h) => `${at(h)},${loc},16.7,-96.87,${v},3`), n = (k, v) => Array(k).fill(v);
  const A = seq('1', [50, ...n(12, 987.3)]), txt = [head + [...A.slice(5), ...seq('2', [...n(12, 300), 40]), ...seq('3', n(11, 400))].join('\n') + '\n', head + A.slice(0, 7).join('\n') + '\n'];
  const st = stuckNow(txt); assert.deepEqual(st, { 1: 987.3 }); assert.deepEqual(stuckNow([head]), {});
  const m = (id, v) => ({ datetime: { utc: '2026-12-21T13:00:00Z' }, value: v, coordinates: { latitude: 16.7, longitude: -96.87 }, locationsId: id });
  const mark = (v, qc) => [...toRegions([m(1, v), m(2, 40)], Date.UTC(2026, 11, 21, 14), qc, st).values()][0].map(r => r[5]);
  assert.deepEqual(mark(987.3), ['s', undefined]); assert.deepEqual(mark(20), [undefined, undefined]); assert.deepEqual(mark(987.3, { 1: 'h' }), ['h', undefined]);
});
