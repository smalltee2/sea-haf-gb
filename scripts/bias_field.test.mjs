import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { FIELD, FADE, kern, fade, correctV, enc, sums, fieldOf, atStations, corners, passes, stat, judge } from './bias_field.mjs';
import { NGRID, bilinear } from './grid.mjs';
import { LEADS } from './kalman_replay.mjs';
import { REG } from './experts.mjs';

test('fade: full to 72 h (e-fold 48 h), 0 from 84 h; kernel 0 from rmax', () => {
  assert.equal(fade(-5), 1); assert.ok(Math.abs(fade(48) - Math.exp(-1)) < 1e-12); assert.ok(fade(73) < Math.exp(-73 / 48)); assert.equal(fade(FADE.zeroH), 0);
  assert.equal(kern(FIELD.rmax), 0); assert.ok(kern(5) > kern(50) && kern(50) > kern(250) && kern(250) > 0);
});
test('field: near the stations their bias, 0 far away; stations without a bias count for nothing; across the date line', () => {
  const st = [{ lat: 50, lon: 10 }, { lat: 50.2, lon: 10.1 }, { lat: -17, lon: 179.9 }, { lat: 0, lon: 0 }], b = [0.7, 0.7, -0.5, NaN], f = fieldOf(sums(st, b)), at = (a, o) => bilinear((j, i) => f[j * NGRID.nx + i], a, o);
  assert.ok(at(50, 10) > 0.6 && at(50, 10) < 0.7); assert.equal(at(50, 20), 0); assert.equal(at(0, 0), 0); assert.ok(at(-17, -179.9) < -0.4);
  const u = Uint8Array.from(f, enc); assert.equal(u[0], 127); assert.ok(Math.abs((enc(0.7) - 127) / 40 - 0.7) < 1e-9);
});
test('leaving a station out equals the field built without it', () => {
  const st = [{ lat: 50, lon: 10 }, { lat: 50.4, lon: 10.5 }, { lat: 51, lon: 9 }], b = [0.9, 0.2, -0.3], L = atStations(st, b, sums(st, b)), g = fieldOf(sums(st.slice(1), b.slice(1)));
  assert.ok(Math.abs(L[0] - corners(50, 10).reduce((a, [q, w]) => a + w * g[q], 0)) < 1e-4);
});
test('gate: lower RMSE and no lower ETS, enough data', () => {
  const x = (se, h, m, f) => stat([10000, 2e5, 2e5, se, h, m, f]), raw = x(1e6, 300, 200, 300);
  assert.equal(passes(raw, x(9e5, 320, 180, 200)), true); assert.equal(passes(raw, x(11e5, 320, 180, 200)), false); assert.equal(passes(raw, x(9e5, 150, 350, 200)), false);
  assert.equal(passes(stat([100, 2e3, 2e3, 1e4, 0, 0, 0]), stat([100, 2e3, 2e3, 1, 0, 0, 0])), false);
});
test('judge: a steady bias shared by neighbours passes, scattered noise does not', () => {
  const make = bias => { const n0 = 12, H = 3600e3, T0 = Date.UTC(2026, 11, 14), hrs = 24 * 9, st = Array.from({ length: n0 }, (_, i) => ({ id: String(i), lat: 48 + (i % 4) * 0.3, lon: 10 + Math.floor(i / 4) * 0.4, reg: REG.indexOf('Europe') })), T = [], O = [], S = [], B = [];
    for (let h = 1; h <= hrs; h++) st.forEach((_, i) => { const m = 20 + 10 * Math.sin(h / 4); T.push(T0 + h * H); S.push(i); O.push((m + 1) * Math.exp(bias(i, h)) - 1); for (let d = 0; d < LEADS; d++) B.push(m); });
    return { n: T.length, T, O, S, B, st }; }, now = Date.UTC(2026, 11, 23), g = { days: 14, minDays: 3, minN: 1000, minHigh: 50 };
  const a = judge(make(() => 0.6), now, g); assert.equal(a.ok, true); assert.equal(a.regions.Europe.on, true); assert.equal(a.regions.Africa.on, false); assert.ok(a.world.cor.rmse < a.world.raw.rmse);
  assert.equal(judge(make((i, h) => (Math.floor(h / 30) + i) % 2 ? 0.6 : -0.6), now, g).ok, false);
});
test('the page has the same fade and correction', () => {
  const page = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8'), get = n => new RegExp(`const ${n} = (.+);\\n`).exec(page)[1];
  const f = eval(get('fade')), c = eval(get('correctV')); for (const h of [-3, 0, 10, 71, 75, 83, 90]) assert.equal(f(h, FADE), fade(h)); for (const [v, b] of [[0, -1], [20, 0.5], [90, -2]]) assert.equal(c(v, b), correctV(v, b));
  for (const id of ['corT', 'corRow', 'corNote']) assert.ok(page.includes(`id="${id}"`));
});
