// node --test scripts/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import zlib from 'node:zlib';
import { GRID, encode, decode, tileOf, tileCells, cellOf, buildFiles, BANDS, bandOf } from './grid.mjs';
import { parseAscii, toFields, gradsMs, runsIn } from './geos_global.mjs';
import { toRegions, regionOf } from './stations.mjs';

test('one-byte values: round trip within half a step, missing and out-of-range', () => {
  for (const v of [0, 0.5, 9, 9.1, 35.4, 55.5, 125, 300, 900]) { const d = decode(encode(v)), step = 2 * Math.sqrt(Math.max(v, 0.01)) / 8;
    assert.ok(Math.abs(d - v) <= step / 2 + 0.02, `${v} -> ${d}`); }
  assert.equal(encode(NaN), 255); assert.equal(encode(-1), 255); assert.equal(decode(255), null); assert.equal(encode(5000), 254);
});
test('tiles: every grid cell is in exactly one tile, and tileOf / cellOf agree with tileCells', () => {
  const seen = new Uint8Array(GRID.ny * GRID.nx);
  for (let ty = 0; ty < 18; ty++) for (let tx = 0; tx < 36; tx++) { const { rows, cols } = tileCells(ty, tx); for (const j of rows) for (const i of cols) seen[j * GRID.nx + i]++; }
  assert.ok(seen.every(n => n === 1));
  for (const [lat, lon] of [[13.75, 100.5], [-33.9, 151.2], [51.5, -0.12], [89.9, 179.9], [-89.9, -180], [0, 0], [40.7, -74], [64.1, -21.9]]) {
    const [j, i] = cellOf(lat, lon), [ty, tx] = tileOf(GRID.lat0 + j * GRID.dlat, GRID.lon0 + i * GRID.dlon), { rows, cols } = tileCells(ty, tx);
    assert.ok(rows.includes(j) && cols.includes(i), `${lat},${lon}`);
  }
  assert.deepEqual(cellOf(0, 179.9), [180, 0]);   // nearer to 180° W (the same meridian) than to 179.375° E
});
test('files: step maps and tiles decode back to the field', () => {
  const n = GRID.ny * GRID.nx, f = k => Float32Array.from({ length: n }, (_, p) => (p % 997) / 3 + k);
  const F = [f(0), f(1), f(2)]; F[1][5] = NaN;
  const { steps, tiles } = buildFiles(F); assert.equal(steps.length, 3); assert.equal(tiles.size, 648);
  const m1 = zlib.inflateSync(steps[1]); assert.equal(m1.length, n); assert.equal(m1[5], 255); assert.ok(Math.abs(decode(m1[1234]) - F[1][1234]) <= Math.sqrt(F[1][1234]) / 8 + 0.02);
  const [ty, tx] = tileOf(13.75, 100.5), { rows, cols } = tileCells(ty, tx), u = zlib.inflateSync(tiles.get(`${ty}_${tx}`)), [j, i] = cellOf(13.75, 100.5);
  const p = (rows.indexOf(j) * cols.length + cols.indexOf(i)) * 3; for (let k = 0; k < 3; k++) assert.equal(u[p + k], encode(F[k][j * GRID.nx + i]));
  assert.ok(steps[0].length < 200e3);
});
test('bands: US EPA 2024 breakpoints compared on one decimal', () => {
  assert.equal(bandOf(9.0)[0], 'good'); assert.equal(bandOf(9.04)[0], 'good'); assert.equal(bandOf(9.1)[0], 'moderate');
  assert.equal(bandOf(35.4)[0], 'moderate'); assert.equal(bandOf(35.5)[0], 'usg'); assert.equal(bandOf(225.5)[0], 'hazardous');
  assert.deepEqual(BANDS.map(b => b[1]), [9.0, 35.4, 55.4, 125.4, 225.4, Infinity]);
});
test('page copies of the grid code are identical to scripts/grid.mjs', () => {
  const page = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8'), src = fs.readFileSync(new URL('./grid.mjs', import.meta.url), 'utf8');
  const grab = (txt, start) => { const a = txt.indexOf(start); assert.ok(a >= 0, start); let d = 0, k = a;
    for (; k < txt.length; k++) { const ch = txt[k]; if (ch === '{' || ch === '[' || ch === '(') d++; else if (ch === '}' || ch === ']' || ch === ')') d--; else if (ch === '\n' && d === 0) break; }
    return txt.slice(a, k).replace(/^export /, '').trim(); };
  for (const s of ['const GRID =', 'const TILE =', 'const MISSING', 'const decode', 'const tileOf', 'function tileCells', 'const cellOf', 'const BANDS', 'const bandOf'])
    assert.equal(grab(page, s), grab(src, 'export ' + s).replace(/^export /, '').replace(/ +\/\/.*$/gm, '').trim().replace(/;\s*\/\/.*$/, ';'), s);
});
test('GEOS-FP answer: parsed, checked against the grid, kg/m³ -> µg/m³', () => {
  const lat = Array.from({ length: GRID.ny }, (_, j) => -90 + 0.5 * j), lon = Array.from({ length: GRID.nx }, (_, i) => -180 + 0.625 * i);
  let txt = `pm25, [2][${GRID.ny}][${GRID.nx}]\n`;
  for (let t = 0; t < 2; t++) { for (let y = 0; y < GRID.ny; y++) txt += `[${t}][${y}], ${lon.map((_, i) => (y === 0 && i === 0 ? 1e15 : (y + i / 100 + t) * 1e-9)).join(', ')}\n`; txt += '\n'; }
  txt += `\ntime, [2]\n739952.9375, 739953.0625\nlat, [${GRID.ny}]\n${lat.join(', ')}\nlon, [${GRID.nx}]\n${lon.join(', ')}\n`;
  const F = toFields(parseAscii(txt, 'pm25')); assert.equal(F.length, 2); assert.ok(Number.isNaN(F[0][0]));
  assert.ok(Math.abs(F[1][200 * GRID.nx + 50] - (200 + 0.5 + 1)) < 1e-3);
  const bad = txt.replace(`lon, [${GRID.nx}]\n-180`, `lon, [${GRID.nx}]\n-179`); assert.throws(() => toFields(parseAscii(bad, 'pm25')), /axes/);
  assert.equal(new Date(gradsMs(739952.9375)).toISOString(), '2026-12-01T22:30:00.000Z');
  assert.deepEqual(runsIn('tavg3_2d_aer_Nx.20261202_00 tavg3_2d_aer_Nx.20261203_12 tavg3_2d_aer_Nx.20261203_00'), ['20261203', '20261202']);
});
test('OpenAQ latest -> regions: newest value per location, age and range limits', () => {
  const now = Date.parse('2026-12-14T00:00:00Z'), m = (id, lat, lon, v, h) => ({ locationsId: id, value: v, coordinates: { latitude: lat, longitude: lon }, datetime: { utc: new Date(now - h * 3600e3).toISOString() } });
  const R = toRegions([m(1, 13.7, 100.5, 40, 1), m(1, 13.7, 100.5, 30, 2), m(2, 51.5, -0.1, 8, 0.5), m(3, 0, 0, -5, 1), m(4, 0, 0, 2000, 1), m(5, 10, 10, 5, 4), { value: 3 }], now);
  assert.deepEqual([...R.keys()].sort(), ['3_9', '4_5']);
  assert.deepEqual(R.get('3_9').map(r => [r[4], r[2]]), [[1, 40]]); assert.deepEqual(regionOf(-90, -180), [0, 0]); assert.deepEqual(regionOf(90, 180), [5, 11]);
});
