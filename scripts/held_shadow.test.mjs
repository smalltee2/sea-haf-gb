import test from 'node:test';
import assert from 'node:assert/strict';
import { packAdj, unpackAdj, CODE_SCALE, scoreFresh, closeWindows, summarize, shadowAdjust } from './held_shadow.mjs';
import { heldValue } from './held.mjs';

test('snapshot adjustments: delta-coded bytes round-trip within one code step', () => {
  const leads = 72, a = new Float32Array(3 * leads);
  for (let s = 0; s < 3; s++) for (let l = 0; l < leads; l++) a[s * leads + l] = [1.79, -1.8, 0.3][s] * Math.exp(-l / 30);
  const b = unpackAdj(packAdj(a, leads), leads);
  for (let q = 0; q < a.length; q++) assert.ok(Math.abs(a[q] - b[q]) <= CODE_SCALE / 2 + 1e-6, `${a[q]} vs ${b[q]}`);
});

test('scoring is causal: only leads 1..72 h after the issue count, lead days and 00 UTC windows', async () => {
  const t0 = Date.UTC(2026, 11, 14, 0), leads = 72, op = new Float32Array(leads).fill(0.5), lso = new Float32Array(leads).fill(0.25);
  const snaps = [{ t0, run: 'r', leads, at: new Map([[7, 0]]), op, lso }];
  const runOf = () => ({ at: async () => 20 }), files = new Map(), dayStats = d => { if (!files.has(d)) files.set(d, { day: d }); return files.get(d); }, win = {};
  const row = h => [13.75, 100.5, 30, Math.round((t0 + h * 3600e3) / 60e3), 7];
  // ends of the hour: 1 h (lead 0.5, too early), 2 h (lead 1.5), 30 h (lead day 2), 80 h (beyond 72 h); and an unknown station
  const n = await scoreFresh([row(1), row(2), row(30), row(80), [0, 0, 5, Math.round((t0 + 5 * 3600e3) / 60e3), 99]], snaps, runOf, dayStats, win);
  assert.equal(n, 2);
  const d1 = files.get('20261214').hourly.World['1'], d2 = files.get('20261215').hourly.World['2'];
  assert.equal(d1.raw.n, 1); assert.equal(d2.raw.n, 1);
  assert.ok(Math.abs(d1.op.sm - heldValue(20, 0.5)) < 1e-9 && Math.abs(d1.lso.sm - heldValue(20, 0.25)) < 1e-9);
  assert.equal(Object.keys(win).length, 2);
  // windows close after the day and the grace hours; fewer than 18 hours: dropped
  assert.equal(closeWindows(win, t0 + 10 * 3600e3, dayStats), 0); assert.equal(Object.keys(win).length, 2);
  assert.equal(closeWindows(win, t0 + 60 * 3600e3, dayStats), 0); assert.equal(Object.keys(win).length, 0);
});

test('daily windows: 24-h means of the 00 UTC issue, and the summary gate', async () => {
  const t0 = Date.UTC(2026, 11, 14, 0), leads = 72, snaps = [{ t0, run: 'r', leads, at: new Map([[1, 0]]), op: new Float32Array(leads).fill(Math.log(42 / 22)), lso: new Float32Array(leads).fill(Math.log(42 / 22)) }];
  const files = new Map(), dayStats = d => { if (!files.has(d)) files.set(d, { day: d }); return files.get(d); }, win = {};
  const rows = []; for (let h = 2; h <= 24; h++) rows.push([13.75, 100.5, 40, Math.round((t0 + h * 3600e3) / 60e3), 1]);
  await scoreFresh(rows, snaps, () => ({ at: async () => 20 }), dayStats, win);
  assert.equal(closeWindows(win, t0 + 30 * 3600e3, dayStats), 1);
  const S = summarize([...files.values()]), d = S.daily.World['1'];
  assert.equal(d.raw.n, 1); assert.equal(d.raw.miss, 1); assert.equal(d.op.hit, 1);
  assert.equal(S.gate.hourly.World['1'].op.pass, true); assert.equal(S.gate.hourly.World['1'].lso.pass, true);
});

test('shadowAdjust: no wind keeps the upwind point at the station; leave-station-out drops a lone station to zero', () => {
  const pts = [{ lat: 13.75, lon: 100.5, r: 1, loc: 'a' }], { op, lso } = shadowAdjust(pts, Date.UTC(2026, 11, 14), { wind: null, rain: null, ftrans: null });
  assert.ok(op[0] > 0.7 && op[0] < 0.85, `op ${op[0]}`); assert.ok(op[71] < op[0]); assert.equal(lso[0], 0);
});
