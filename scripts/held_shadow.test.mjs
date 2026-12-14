import test from 'node:test';
import assert from 'node:assert/strict';
import { packAdj, unpackAdj, CODE_SCALE, scoreFresh, closeWindows, summarize, shadowAdjust, adjAt, LEADS, speciesField, rowsToFit, fitLayer1, ROW_COLS } from './held_shadow.mjs';
import { heldValue } from './held.mjs';

const H = 3600e3, hourly = n => Array.from({ length: n }, (_, k) => k + 1);

test('snapshot adjustments: delta-coded bytes round-trip within one code step', () => {
  const leads = LEADS.length, a = new Float32Array(3 * leads);
  for (let s = 0; s < 3; s++) for (let l = 0; l < leads; l++) a[s * leads + l] = [1.79, -1.8, 0.3][s] * Math.exp(-LEADS[l] / 30);
  const b = unpackAdj(packAdj(a, leads), leads);
  for (let q = 0; q < a.length; q++) assert.ok(Math.abs(a[q] - b[q]) <= CODE_SCALE / 2 + 1e-6, `${a[q]} vs ${b[q]}`);
});

test('LEADS and adjAt: hourly to 72 h, every 3 h to 120 h, linear between the nodes', () => {
  assert.equal(LEADS.length, 88); assert.equal(LEADS[71], 72); assert.equal(LEADS[72], 75); assert.equal(LEADS.at(-1), 120);
  const a = Float32Array.from(LEADS.map(L => L / 100));
  assert.ok(Math.abs(adjAt(a, 0, LEADS, 1.5) - 0.015) < 1e-6); assert.ok(Math.abs(adjAt(a, 0, LEADS, 73) - 0.73) < 1e-6);
  assert.ok(Math.abs(adjAt(a, 0, LEADS, 120) - 1.2) < 1e-6); assert.equal(adjAt(a, 0, LEADS, 0.5), null); assert.equal(adjAt(a, 0, LEADS, 121), null);
});

test('scoring is causal: only leads 1..120 h after the issue count, lead days 1-5 and 00 UTC windows', async () => {
  const t0 = Date.UTC(2026, 11, 14, 0), leads = LEADS, op = new Float32Array(leads.length).fill(0.5), lso = new Float32Array(leads.length).fill(0.25);
  const snaps = [{ t0, run: 'r', leads, w: [1, 1, 1, 1], at: new Map([[7, 0]]), op, lso }];
  const runOf = () => ({ at: async () => 20 }), files = new Map(), dayStats = d => { if (!files.has(d)) files.set(d, { day: d }); return files.get(d); }, win = {};
  const row = h => [13.75, 100.5, 30, Math.round((t0 + h * H) / 60e3), 7];
  // ends of the hour: 1 h (lead 0.5, too early), 2 h (lead 1.5), 30 h (lead day 2), 100 h (day 5), 130 h (beyond 120 h); an unknown station
  const n = await scoreFresh([row(1), row(2), row(30), row(100), row(130), [0, 0, 5, Math.round((t0 + 5 * H) / 60e3), 99]], snaps, runOf, dayStats, win);
  assert.equal(n, 3);
  const d1 = files.get('20261214').hourly.World['1'], d2 = files.get('20261215').hourly.World['2'], d5 = files.get('20261218').hourly.World['5'];
  assert.equal(d1.raw.n, 1); assert.equal(d2.raw.n, 1); assert.equal(d5.raw.n, 1);
  assert.ok(Math.abs(d1.op.sm - heldValue(20, 0.5)) < 1e-9 && Math.abs(d1.lso.sm - heldValue(20, 0.25)) < 1e-9);
  // no Layer 1: base = raw and the unified methods equal HELD on raw
  assert.equal(d1.base.sm, 20); assert.equal(d1.uni_op.sm, d1.op.sm); assert.equal(d1.uni_lso.sm, d1.lso.sm);
  assert.equal(Object.keys(win).length, 3);
  // windows close after the day and the grace hours; fewer than 18 hours: dropped
  assert.equal(closeWindows(win, t0 + 10 * H, dayStats), 0); assert.equal(Object.keys(win).length, 3);
  assert.equal(closeWindows(win, t0 + 130 * H, dayStats), 0); assert.equal(Object.keys(win).length, 0);
});

test('Layer 1 in scoring: the snapshot weights scale the base; the unified methods adjust that base', async () => {
  const t0 = Date.UTC(2026, 11, 14, 0), n = 72, snaps = [{ t0, run: 'r', leads: hourly(n), w: [1.5, 1, 1, 1], at: new Map([[1, 0]]),
    op: new Float32Array(n).fill(0), lso: new Float32Array(n).fill(0), uniOp: new Float32Array(n).fill(0.1), uniLso: new Float32Array(n).fill(0) }];
  const files = new Map(), dayStats = d => { if (!files.has(d)) files.set(d, { day: d }); return files.get(d); };
  await scoreFresh([[13.75, 100.5, 30, Math.round((t0 + 3 * H) / 60e3), 1]], snaps, () => ({ at: async () => 20, factor: (la, lo, t, w) => 0.5 * w[0] + 0.5 }), dayStats, {});
  const d = files.get('20261214').hourly.World['1'];
  assert.equal(d.raw.sm, 20); assert.equal(d.base.sm, 25); assert.ok(Math.abs(d.uni_op.sm - heldValue(25, 0.1)) < 1e-5); assert.equal(d.uni_lso.sm, 25);
});

test('daily windows: 24-h means of the 00 UTC issue, and the summary gate', async () => {
  const t0 = Date.UTC(2026, 11, 14, 0), leads = hourly(72), a = new Float32Array(72).fill(Math.log(42 / 22));
  const snaps = [{ t0, run: 'r', leads, w: [1, 1, 1, 1], at: new Map([[1, 0]]), op: a, lso: a }];
  const files = new Map(), dayStats = d => { if (!files.has(d)) files.set(d, { day: d }); return files.get(d); }, win = {};
  const rows = []; for (let h = 2; h <= 24; h++) rows.push([13.75, 100.5, 40, Math.round((t0 + h * H) / 60e3), 1]);
  await scoreFresh(rows, snaps, () => ({ at: async () => 20 }), dayStats, win);
  assert.equal(closeWindows(win, t0 + 30 * H, dayStats), 1);
  const S = summarize([...files.values()]), d = S.daily.World['1'];
  assert.equal(d.raw.n, 1); assert.equal(d.raw.miss, 1); assert.equal(d.op.hit, 1);
  assert.equal(S.gate.hourly.World['1'].op.pass, true); assert.equal(S.gate.hourly.World['1'].lso.pass, true); assert.equal(S.gate.hourly.World['1'].base.pass, false);
});

test('shadowAdjust: no wind keeps the upwind point at the station; leave-station-out drops a lone station to zero; r1 gives the unified arrays', () => {
  const pts = [{ lat: 13.75, lon: 100.5, r: 1, loc: 'a' }], { op, lso, uniOp } = shadowAdjust(pts, Date.UTC(2026, 11, 14), { wind: null, rain: null, ftrans: null });
  assert.ok(op[0] > 0.7 && op[0] < 0.85, `op ${op[0]}`); assert.ok(op[71] < op[0]); assert.ok(op[87] < op[71] && op[87] > 0); assert.equal(lso[0], 0); assert.equal(uniOp, null);
  const u = shadowAdjust([{ ...pts[0], r1: 0.5 }], Date.UTC(2026, 11, 14), { wind: null, rain: null, ftrans: null, leads: [1, 2] });
  assert.equal(u.op.length, 2); assert.ok(u.uniOp[0] > 0.3 && u.uniOp[0] < u.op[0]);
  const P = shadowAdjust([{ lat: 13.75, lon: 100.5, r: 1, loc: 'a' }, { lat: 13.75, lon: 101, r: -1, loc: 'b' }], Date.UTC(2026, 11, 14),
    { wind: () => [10, 0], rain: null, ftrans: null, leads: [6], parts: true });
  assert.ok(P.eulOp && P.lagOp); assert.ok(P.lagOp[1] > P.eulOp[1], 'downwind station b gets the positive innovation of a along the trajectory');
});

test('speciesField: nearest map and point, carbon the rest, fTrans and the Layer-1 factor', () => {
  const grid = { lat0: -90, dlat: 0.5, ny: 361, lon0: -180, dlon: 0.625, nx: 576 }, N = grid.ny * grid.nx, u = new Uint8Array(2 * 3 * N);
  const j = Math.round((13.75 + 90) / 0.5), i = Math.round((100.5 + 180) / 0.625), q = j * grid.nx + i;
  u[q] = 127; u[N + q] = 0; u[2 * N + q] = 51;   // step 0: dust 0.5, salt 0, inorganic ~0.2
  u[3 * N + q] = 255;                            // step 1: missing
  const F = speciesField({ grid, times: [0, 3 * H], groups: ['dust', 'salt', 'inorg'] }, u);
  const f = F.frac(13.75, 100.5, H); assert.ok(Math.abs(f[2] - 0.5) < 1e-6 && Math.abs(f[1] - 51 / 254) < 1e-6 && Math.abs(f.reduce((a, b) => a + b, 0) - 1) < 1e-9);
  assert.ok(Math.abs(F.ftrans(13.75, 100.5, 0) - (0.5 + 0.5 * 51 / 254)) < 1e-6); assert.equal(F.frac(13.75, 100.5, 3 * H), null);
  assert.equal(F.factor(13.75, 100.5, 0, [1, 1, 1, 1]), 1); assert.ok(Math.abs(F.factor(13.75, 100.5, 0, [1, 1, 0.5, 1]) - 0.75) < 1e-6);
  assert.equal(F.factor(13.75, 100.5, 3 * H, [1, 1, 0.5, 1]), 1); assert.equal(speciesField(null, u), null);
});

test('Layer-1 rows and fit: columns to rows, both modes fitted, raw weights while the test fails', () => {
  const data = Object.fromEntries(ROW_COLS.map(c => [c, []]));
  for (const [k, reg] of ['Asia', 'Europe', 'North America'].entries()) for (let s = 0; s < 4; s++) for (let h = 0; h < 30; h++) {
    const fd = ((s + h) % 5) / 10, raw = 20 + h, obs = raw * (1 - 0.6 * fd);   // the model's dust 2.5 times too high everywhere
    data.t.push(490000 + h * 6); data.loc.push(`${k}-${s}`); data.reg.push(reg); data.obs.push(obs); data.raw.push(raw); data.fc.push(1 - fd); data.fi.push(0); data.fd.push(fd); data.fs.push(0); }
  const rows = rowsToFit([{ cols: ROW_COLS, data }]); assert.equal(rows.length, 360); assert.ok(Math.abs(rows[1].comp.dust + rows[1].comp.carb - 21) < 1e-9);
  const S = fitLayer1(rows, 1); assert.equal(S.mode, 'anthro_floor'); assert.equal(S.natural.pass, true, S.natural.reason); assert.ok(S.natural.wFitted[2] < 0.8);
  assert.deepEqual(S.w, S.anthro_floor.pass ? S.anthro_floor.wFitted : [1, 1, 1, 1]);
  const flat = fitLayer1(rowsToFit([{ cols: ROW_COLS, data: { ...data, obs: data.raw } }]), 1); assert.equal(flat.active, false); assert.deepEqual(flat.w, [1, 1, 1, 1]);
});
