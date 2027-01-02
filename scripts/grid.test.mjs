// node --test scripts/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import zlib from 'node:zlib';
import { GRID, NGRID, encode, decode, tileOf, tileCells, cellOf, buildFiles, BANDS, bandOf, ntileRange, bilinear } from './grid.mjs';
import { collectParts, get, parseDods, toCodes, coarse, gradsMs, runsIn, checkTimes } from './geos_global.mjs';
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
  for (const s of ['const GRID =', 'const TILE =', 'const MISSING', 'const decode', 'const tileOf', 'function tileCells', 'const cellOf', 'const BANDS', 'const bandOf', 'const encode', 'const NGRID', 'const FSUB', 'function ntileRange', 'function bilinear', 'const FGRID', 'const XNAMES', 'const XSCALE', 'const DSCLIP', 'function dsFactor', 'const isDay', 'const fineOf', 'const fineCentre', 'function ftileRange'])
    assert.equal(grab(page, s), grab(src, 'export ' + s).replace(/^export /, '').replace(/ +\/\/.*$/gm, '').trim().replace(/;\s*\/\/.*$/, ';'), s);
});
test('page copy of the score regions is identical to scripts/score.mjs', () => {
  const page = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8'), src = fs.readFileSync(new URL('./score.mjs', import.meta.url), 'utf8');
  const cut = (txt, a, b) => { const i = txt.indexOf(a); assert.ok(i >= 0, a); return txt.slice(i + a.length, txt.indexOf(b, i)); };
  assert.equal(cut(page, 'const SC_REGIONS = [', '];'), cut(src, 'export const REGIONS = [', '];'));
  assert.equal(cut(page, 'const scRegion = (a, o) => (SC_REGIONS', ';\n'), cut(src, 'export const regionName = (a, o) => (REGIONS', ';\n'));
});
test('GEOS-FP binary answer: parsed, checked against the grid, coded; world map = every second point', () => {
  const { ny, nx } = NGRID, nt = 2, n = nt * ny * nx;
  const head = Buffer.from(`Dataset {\n Grid {\n ARRAY:\n Float32 pm25[time = ${nt}][lat = ${ny}][lon = ${nx}];\n MAPS: ...\n } pm25;\n} x;\nData:\n`);
  const arr = (vals, bytes) => { const b = Buffer.alloc(8 + vals.length * bytes); b.writeInt32BE(vals.length, 0); b.writeInt32BE(vals.length, 4);
    vals.forEach((v, k) => (bytes === 4 ? b.writeFloatBE(v, 8 + 4 * k) : b.writeDoubleBE(v, 8 + 8 * k))); return b; };
  const vals = Array.from({ length: n }, (_, k) => (k === 0 ? 1e15 : ((Math.floor(k / nx) % ny) / 10) * 1e-9));
  const lat = Array.from({ length: ny }, (_, j) => -90 + 0.25 * j), lon = Array.from({ length: nx }, (_, i) => -180 + 0.3125 * i);
  const buf = Buffer.concat([head, arr(vals, 4), arr([739952.9375, 739953.0625], 8), arr(lat, 8), arr(lon, 8)]);
  const P = parseDods(buf, 'pm25'); assert.equal(P.nt, 2); assert.ok(Number.isNaN(P.data[0]));
  const C = toCodes(P); assert.equal(C.codes[0][0], 255); assert.ok(Math.abs(decode(C.codes[1][400 * nx + 7]) - 40) < 1.6);
  const w = coarse(C.codes[1]); assert.equal(w[200 * GRID.nx + 5], C.codes[1][400 * nx + 10]);
  assert.throws(() => toCodes({ ...P, lon: P.lon.map(v => v + 1) }), /axes/);
  assert.equal(new Date(gradsMs(739952.9375)).toISOString(), '2026-12-01T22:30:00.000Z');
  assert.deepEqual(runsIn('inst1_2d_hwl_Nx.20261202_00 inst1_2d_hwl_Nx.20261203_12 inst1_2d_hwl_Nx.20261203_00 tavg3_2d_aer_Nx.20261204_00'), ['20261203', '20261202']);
  const r0 = Date.UTC(2026, 11, 13), ax = Array.from({ length: 81 }, (_, k) => r0 - 1.5 * 3600e3 + k * 3 * 3600e3 + 60e3);
  ax[12] = gradsMs(10969.4375); const ok = checkTimes(ax, r0, -1.5, 3); assert.ok(ok.good); assert.deepEqual(ok.bad, [12]); assert.equal(ok.times[12], r0 + 34.5 * 3600e3);
  assert.equal(checkTimes(ax.map(t => t + 864e5), r0, -1.5, 3).good, false);
  // hourly runs (inst1_2d_hwl_Nx, from 14 Dec 2026): 22 UTC the day before, then every hour
  const ah = Array.from({ length: 243 }, (_, k) => r0 + (k - 2) * 3600e3); const oh = checkTimes(ah, r0);
  assert.ok(oh.good); assert.equal(oh.bad.length, 0); assert.equal(oh.times[2], r0); assert.equal(oh.times[242], r0 + 240 * 3600e3);
  assert.equal(gradsMs(739964.9166666666), Date.UTC(2026, 11, 13, 22));
});
test('detail tiles: native rows and columns with a margin; bilinear', () => {
  const R = ntileRange(10, 28); assert.equal(R.own0, 400); assert.equal(R.j0, 399); assert.equal(R.j1, 440); assert.equal(R.cols.length, 34); assert.equal(R.cols[0], 895);
  assert.deepEqual(ntileRange(0, 0).cols.slice(0, 2), [1151, 0]); assert.equal(ntileRange(17, 0).own1, 720);
  const f = (j, i) => j * 2 + i;   // linear: bilinear must be exact
  const v = bilinear(f, 13.8, 100.55), fy = (13.8 + 90) / 0.25, fx = (100.55 + 180) / 0.3125; assert.ok(Math.abs(v - (fy * 2 + fx)) < 1e-9);
  assert.equal(bilinear(() => null, 0, 0), null);
});
test('OpenAQ latest -> regions: newest value per location, age and range limits', () => {
  const now = Date.parse('2026-12-14T00:00:00Z'), m = (id, lat, lon, v, h) => ({ locationsId: id, value: v, coordinates: { latitude: lat, longitude: lon }, datetime: { utc: new Date(now - h * 3600e3).toISOString() } });
  const R = toRegions([m(1, 13.7, 100.5, 40, 1), m(1, 13.7, 100.5, 30, 2), m(2, 51.5, -0.1, 8, 0.5), m(3, 0, 0, -5, 1), m(4, 0, 0, 2000, 1), m(5, 10, 10, 5, 4), { value: 3 }], now);
  assert.deepEqual([...R.keys()].sort(), ['3_9', '4_5']);
  assert.deepEqual(R.get('3_9').map(r => [r[4], r[2]]), [[1, 40]]); assert.deepEqual(regionOf(-90, -180), [0, 0]); assert.deepEqual(regionOf(90, 180), [5, 11]);
});

test('species tiles for the place panel: [cell][step][group] in tileCells order', async () => {
  const { spTiles, SP } = await import('./geos_global.mjs');
  const { ny, nx } = SP.grid, N = ny * nx, nS = 2, codes = new Uint8Array(nS * 3 * N);
  const [j, i] = cellOf(13.75, 100.5), [ty, tx] = tileOf(13.75, 100.5);
  for (let s = 0; s < nS; s++) for (let g = 0; g < 3; g++) codes[s * 3 * N + g * N + j * nx + i] = 10 * s + g + 1;
  const t = spTiles(codes, nS); assert.equal(t.size, 648);
  const u = zlib.inflateSync(t.get(`${ty}_${tx}`)), { rows, cols } = tileCells(ty, tx), p = (rows.indexOf(j) * cols.length + cols.indexOf(i)) * nS * 3;
  assert.deepEqual([...u.subarray(p, p + 6)], [1, 2, 3, 11, 12, 13]);
});

test('GEOS-FP download: an answer cut short is asked for again, and is an error when it never comes whole', async () => {
  const head = Buffer.from('Dataset {\n Float32 pm25[time = 1][lat = 2][lon = 2];\n} x;\nData:\n'), i4 = n => { const b = Buffer.alloc(8); b.writeInt32BE(n, 0); b.writeInt32BE(n, 4); return b; };
  const f4 = a => { const b = Buffer.alloc(4 * a.length); a.forEach((v, k) => b.writeFloatBE(v, 4 * k)); return b; }, f8 = a => { const b = Buffer.alloc(8 * a.length); a.forEach((v, k) => b.writeDoubleBE(v, 8 * k)); return b; };
  const whole = Buffer.concat([head, i4(4), f4([1, 2, 3, 4]), i4(1), f8([5]), i4(2), f8([0, 1]), i4(2), f8([0, 1])]), real = globalThis.fetch;
  let n = 0, cutFirst = 2;
  globalThis.fetch = async () => new Response(n++ < cutFirst ? whole.subarray(0, head.length + 8 + 6 + n) : whole);
  try {
    const P = await get('https://x.test/', 5, 3, b => parseDods(b, 'pm25'), 0);
    assert.deepEqual([...P.data], [1, 2, 3, 4]); assert.equal(n, 3);
    n = 0; cutFirst = 9;
    await assert.rejects(get('https://x.test/', 5, 3, b => parseDods(b, 'pm25'), 0), /cut short/); assert.equal(n, 3);
  } finally { globalThis.fetch = real; }
});

test('GEOS-FP parts: what one hourly run got is kept, the next one asks only for the rest', async () => {
  const fs = await import('node:fs/promises'), os = await import('node:os'), path = await import('node:path');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'parts-')), chunks = [[0, 1], [2, 3], [4, 4]]; let asked = [], bad = 2;
  const one = async (a, b) => { asked.push(a); if (a === bad) throw new Error('fetch failed'); const time = []; for (let k = a; k <= b; k++) time.push(k); return { codes: time.map(k => Uint8Array.of(k, k + 1, 255)), max: b, time }; };
  try {
    await assert.rejects(collectParts(chunks, dir, one, 1), /2 of 3 parts so far \(0 from/); assert.deepEqual(asked, [0, 2, 4]);
    await fs.writeFile(path.join(dir, '4-4.bin'), 'x');   // a damaged part is asked for again
    asked = []; bad = -1; const got = await collectParts(chunks, dir, one, 1);
    assert.deepEqual(asked, [2, 4]); assert.deepEqual(got.flatMap(g => g.time), [0, 1, 2, 3, 4]);
    assert.deepEqual(got.flatMap(g => g.codes).map(u => [...u]), [0, 1, 2, 3, 4].map(k => [k, k + 1, 255]));
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('GEOS-FP species: the answers one try got are kept, the next try asks only for the rest and then clears them', async () => {
  const fs = await import('node:fs/promises'), os = await import('node:os'), path = await import('node:path');
  const { writeSpecies, SP } = await import('./geos_global.mjs'), was = { ...SP }, real = globalThis.fetch;
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sp-')), keep = path.join(dir, 'state', 'parts', '20270101');
  const i4 = n => { const b = Buffer.alloc(8); b.writeInt32BE(n, 0); b.writeInt32BE(n, 4); return b; }, f8 = a => { const b = Buffer.alloc(8 * a.length); a.forEach((v, k) => b.writeDoubleBE(v, 8 * k)); return b; };
  let asked = [], bad = 'sssmass25';
  globalThis.fetch = async url => { const [, v, a, b] = /\?(\w+)\[(\d+):3:(\d+)\]/.exec(url), nt = (b - a) / 3 + 1; asked.push(`${v} ${a}`);
    if (v === bad) throw new TypeError('fetch failed');
    const f = Buffer.alloc(4 * nt * 4); for (let k = 0; k < nt * 4; k++) f.writeFloatBE(1e-9, 4 * k);
    return new Response(Buffer.concat([Buffer.from(`Dataset {\n Float32 ${v}[time = ${nt}][lat = 2][lon = 2];\n} x;\nData:\n`), i4(nt * 4), f, i4(nt), f8(new Array(nt).fill(0)), i4(2), f8([0, 1]), i4(2), f8([0, 1])])); };
  try {
    Object.assign(SP, { grid: { ...SP.grid, ny: 2, nx: 2 }, chunk: 2, tries: 1 });
    const times = Array.from({ length: 12 }, (_, k) => k * 3600e3);   // steps 0, 3, 6, 9 in two requests for each of the three variables
    await assert.rejects(writeSpecies(dir, '20270101', () => null, times, 12, keep), /8 of 12 maps so far \(kept for the next try\): fetch failed/);
    assert.deepEqual(asked.sort(), ['dusmass25 0', 'dusmass25 6', 'so4smass 0', 'so4smass 6', 'sssmass25 0', 'sssmass25 6']); assert.equal((await fs.readdir(keep)).length, 4);
    await fs.writeFile(path.join(keep, 'sp-so4smass-6-9.bin'), 'x');   // a damaged answer is asked for again
    asked = []; bad = ''; assert.equal(await writeSpecies(dir, '20270101', () => null, times, 12, keep), 4);
    assert.deepEqual(asked.sort(), ['so4smass 6', 'sssmass25 0', 'sssmass25 6']); assert.deepEqual(await fs.readdir(keep), []);
    assert.equal(zlib.inflateSync(await fs.readFile(path.join(dir, 'arch', '20270101', 'sp.bin'))).length, 4 * 3 * 4);
  } finally { globalThis.fetch = real; Object.assign(SP, was); await fs.rm(dir, { recursive: true, force: true }); }
});
