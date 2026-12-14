// Tests of the 9-km downscaling: node --test scripts/ds.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { FGRID, XSCALE, dsFactor, isDay, fineOf, fineCentre, ftileRange, ntileRange } from './grid.mjs';
import { anomaly, anomalyGaps, tileFile } from './downscale.mjs';
import { ridge, readPairs, fitAndTest } from './fit_downscale.mjs';

test('fine cells: centre and nearest cell agree, tiles cover the grid once', () => {
  for (const [la, lo] of [[13.75, 100.52], [-33.9, 151.2], [51.5, -0.12], [0, -180], [89.9, 179.95]]) {
    const [J, I] = fineOf(la, lo), [a, o] = fineCentre(J, I);
    assert.ok(Math.abs(a - la) <= FGRID.dlat / 2 + 1e-9 && Math.abs(((o - lo + 540) % 360) - 180) <= FGRID.dlon / 2 + 1e-9);
  }
  const seen = new Uint8Array(FGRID.ny * FGRID.nx);
  for (let ty = 0; ty < 18; ty++) for (let tx = 0; tx < 36; tx++) { const { J0, nr, I0, nc } = ftileRange(ty, tx), { own0 } = ntileRange(ty, tx);
    assert.equal(J0, 3 * own0); for (let r = 0; r < nr; r++) for (let q = 0; q < nc; q++) seen[(J0 + r) * FGRID.nx + I0 + q]++; }
  assert.ok(seen.every(v => v === 1));
});

test('factor: exp of the anomalies, clipped; day by solar time', () => {
  assert.equal(dsFactor([0, 0, 0], [1, 1, 1]), 1);
  assert.ok(Math.abs(dsFactor([XSCALE[0], 0, 0], [0.3, 0, 0]) - Math.exp(0.3)) < 1e-12);
  assert.equal(dsFactor([127, 0, 0], [5, 0, 0]), 2); assert.equal(dsFactor([-127, 0, 0], [5, 0, 0]), 0.5);
  const t = Date.parse('2026-12-14T06:00Z');           // 13 h in Bangkok, 06 h at Greenwich, 01 h at 75° W
  assert.equal(isDay(t, 100.5), true); assert.equal(isDay(t, 0), true); assert.equal(isDay(t, -75), false);
});

test('anomaly: zero on a flat field, the box mean removed, wraps in longitude', () => {
  const ny = 9, nx = 12, a = new Float32Array(ny * nx).fill(3);
  assert.ok(anomaly(a, ny, nx, 3).every(v => Math.abs(v) < 1e-6));
  a[4 * nx + 0] = 12;                                  // a spike on the first column
  const x = anomaly(a, ny, nx, 3);
  assert.ok(Math.abs(x[4 * nx] - (12 - (12 + 8 * 3) / 9)) < 1e-5);
  assert.ok(Math.abs(x[4 * nx + nx - 1] - (3 - (12 + 8 * 3) / 9)) < 1e-5);   // the neighbour across the date line sees it
  assert.ok(Math.abs(x[0]) < 1e-6);
});

test('tile file: [k][row][col] of the tile, none when all zero', () => {
  const n = FGRID.ny * FGRID.nx, X = [new Int8Array(n), new Int8Array(n), new Int8Array(n)];
  assert.equal(tileFile(X, 10, 20), null);
  const { J0, nr, I0, nc } = ftileRange(10, 20); X[1][(J0 + 2) * FGRID.nx + I0 + 5] = -7;
  const b = new Int8Array(zlib.inflateSync(tileFile(X, 10, 20)).buffer.slice(0));
  assert.equal(b.length, 3 * nr * nc); assert.equal(b[nr * nc + 2 * nc + 5], -7); assert.equal(b.filter(v => v).length, 1);
});

test('ridge recovers a known slope; native logs only', () => {
  const X = [], y = []; for (let r = 0; r < 400; r++) { const a = Math.sin(r), b = Math.cos(3 * r); X.push([a, b]); y.push(0.5 + 0.8 * a - 0.3 * b); }
  const f = ridge(X, y, 0); assert.ok(Math.abs(f.beta[0] - 0.8) < 1e-9 && Math.abs(f.beta[1] + 0.3) < 1e-9 && Math.abs(f.a - 0.5) < 1e-9);
  const rows = readPairs(['t,loc,lat,lon,obs,d0,d1\n2026-12-13T01:00Z,a,1,1,10,9,8\n',
    't,loc,lat,lon,obs,b0,b1\n2026-12-13T02:00Z,a,1,1,10,,8\n2026-12-13T02:00Z,a,1,1,10,7,8\n2026-12-13T03:00Z,b,1,1,-1,7,8\n']);
  assert.deepEqual(rows.map(r => [r.loc, r.m]), [['a', 8]]);
});

test('fit and leave-one-region-out test: a real sub-grid signal is kept, noise is not', () => {
  const regs = [[50, 10, 'Europe'], [40, -100, 'North America'], [25, 80, 'South Asia']];
  const make = signal => { const rows = []; let k = 0;
    for (const [la, lo, reg] of regs) for (let s = 0; s < 150; s++) { const xp = ((s * 37) % 61) - 30, noise = ((s * 53) % 17 - 8) / 40;
      for (let h = 0; h < 2; h++) { const m = 20 + (s % 7) * 5, f = signal ? Math.exp(0.5 * xp / XSCALE[0]) : 1, obs = (m + 1) * f * Math.exp(noise) - 1;
        rows.push({ t: Date.parse('2026-12-13T00:00Z') + h * 12 * 3600e3, loc: `${reg}${s}`, lat: la, lon: lo, obs, m, x: [xp, 0, 0], reg, day: h === 0 }); k++; } }
    return rows; };
  const good = fitAndTest(make(true));
  assert.equal(good.used, true, good.reason); assert.ok(Math.abs(good.beta.day[0] - 0.5) < 0.1);
  assert.ok(good.cv.pooled.rmse9km < good.cv.pooled.rmseModel);
  const bad = fitAndTest(make(false));
  assert.equal(bad.used, false); assert.deepEqual(bad.beta.day, [0, 0, 0, 0]);
});

test('anomaly with gaps: mean over the cells with a value; no value or too few around: 0', () => {
  const ny = 9, nx = 12, a = new Float32Array(ny * nx).fill(NaN);
  for (let J = 3; J <= 5; J++) for (let I = 3; I <= 5; I++) a[J * nx + I] = 0.2;
  a[4 * nx + 4] = 1.1;
  const x = anomalyGaps(a, ny, nx);   // box 7: the centre sees 9 values of 49 (more than a fifth? no: 9/49 < 0.2) -> 0
  assert.equal(x[4 * nx + 4], 0);
  const b = new Float32Array(ny * nx).fill(0.3); b[4 * nx + 4] = 1.0; for (let I = 0; I < nx; I++) b[0 * nx + I] = NaN;
  const y = anomalyGaps(b, ny, nx); assert.ok(Math.abs(y[4 * nx + 4] - (1.0 - (1.0 + 48 * 0.3) / 49)) < 1e-5);
  assert.equal(y[0], 0); assert.ok(Number.isFinite(y[nx + 1]));
});

test('AOD input: fitted only as the fourth input, and kept only when the left-out test gains', () => {
  const regs = [[50, 10, 'Europe'], [40, -100, 'North America'], [25, 80, 'South Asia']], rows = [];
  for (const [la, lo, reg] of regs) for (let s = 0; s < 150; s++) { const xa = ((s * 29) % 41) - 20, m = 20 + (s % 7) * 5;
    for (let h = 0; h < 2; h++) rows.push({ t: Date.parse('2026-12-13T00:00Z') + h * 12 * 3600e3, loc: reg + s, lat: la, lon: lo, m,
      obs: (m + 1) * Math.exp(0.8 * xa / XSCALE[3]) - 1, x: [0, 0, 0, xa], reg, day: h === 0 }); }
  const f3 = fitAndTest(rows, 3), f4 = fitAndTest(rows, 4);
  assert.deepEqual(f3.fitted.day, [0, 0, 0, 0]); assert.ok(Math.abs(f4.fitted.day[3] - 0.8) < 0.1);
  assert.ok(f4.cv.pooled.rmse9km < f3.cv.pooled.rmse9km);
});
