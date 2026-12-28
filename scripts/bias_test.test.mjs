import test from 'node:test';
import assert from 'node:assert/strict';
import { near, spreadOf, stats, Sums, diff, own, OWN, bin8 } from './bias_test.mjs';
import { readPairs, REG } from './experts.mjs';

test('neighbours: within the radius, not the station itself or a copy of it, also across the date line', () => {
  const st = [[10, 100], [10, 100.001], [10, 100.5], [10, 106], [-17, 179.9], [-17, -179.9]].map(([lat, lon]) => ({ lat, lon })), nb = near(st);
  assert.deepEqual(nb[0].map(x => x[0]), [2]); assert.deepEqual(nb[4].map(x => x[0]), [5]); assert.ok(nb[4][0][1] < 25);
  assert.equal(near(st, 500, 40, 100)[0].length, 0);
});
test('spread: shrunk toward 0, fades with distance, ignores stations without a bias', () => {
  const b = [NaN, 1, 1]; assert.equal(spreadOf([[0, 5]], b, 100), 0);
  const a = spreadOf([[1, 10]], b, 100), c = spreadOf([[1, 300]], b, 100); assert.ok(a > c && c > 0 && a < 1);
});
test('scores: hits, false alarms, ETS and the paired bootstrap', () => {
  const S = new Sums(['raw', 'x']); for (let d = 0; d < 5; d++) for (let i = 0; i < 20; i++) { const o = i < 10 ? 50 : 10; S.add(d * 864e5, 0, 0, o, [i < 5 || i > 17 ? 60 : 10, o]); }
  const r = stats(S.get(0, S.days(), [0], [0])), x = stats(S.get(1, S.days(), [0], [0])); assert.equal(r.pod, 0.5); assert.equal(r.far, 0.286); assert.equal(x.ets, 1); assert.equal(x.rmse, 0);
  const D = diff(S, 1, [0], [0], 100); assert.ok(D.rmse[2] < 0 && D.ets[1] > 0);
});
test('own: causal (a change after the issue time does not move the correction) and the station bias is found', () => {
  const T0 = Date.UTC(2026, 11, 1), mk = late => { let s = 't,loc,lat,lon,obs,b0,b1,b2,b3,b4,b5,b6,b7,b8,b9\n';
    for (let h = 1; h <= 24 * 6; h++) for (const [id, lon] of [['a', 10], ['b', 10.2]]) s += `${new Date(T0 + h * 3600e3).toISOString().slice(0, 16)}Z,${id},50,${lon},${h > late ? 5 : 40},20,20,,,,,,,,\n`; return own(readPairs([s])); };
  const e = REG.indexOf('Europe'), A = mk(1e9), B = mk(24 * 5 + 12), day = T0 + 5 * 864e5, g = (S, m) => S.get(OWN.indexOf(m), [day], [e], [0]);
  assert.ok(Math.abs(stats(g(A, 'kalman')).bias) < 8 && stats(g(A, 'raw')).bias === -20); assert.ok(stats(g(A, 'spread100')).rmse < 15);
  assert.equal(g(A, 'kalman')[2], g(B, 'kalman')[2]);   // the same corrected values whatever is measured after the issue
  assert.equal(bin8(T0 + 30 * 60e3, 0), 0);
});
