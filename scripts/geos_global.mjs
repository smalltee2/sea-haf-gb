// NASA GEOS-FP aerosol forecast over the whole globe, surface PM2.5, for FAH Global. The files written here are the raw model; the
// page's correction of days 1-3 with the stations is made apart from them (scripts/bias_field.mjs, since 28 Dec 2026).
// Source: the public OPeNDAP (GrADS Data Server) of NASA NCCS, no key:
//   https://opendap.nccs.nasa.gov/dods/GEOS-5/fp/0.25_deg/fcast/inst1_2d_hwl_Nx/inst1_2d_hwl_Nx.<YYYYMMDD>_00
// Hourly values (owner, 14 Dec 2026: hourly instead of the 3-h means of tavg3_2d_aer_Nx, the same model and grid): the
// instantaneous surface PM2.5 at every whole hour of the 00 UTC run, from 22 UTC the day before to 00 UTC on day 11 (243 steps).
// All of it is read and kept for the scores (data/arch); the page shows the first DAYS days (to 00 UTC on day 6).
// Variable pm25 ("total reconstructed dry particulate matter < 2.5 microns": dust, sea salt, black and organic carbon, sulphate,
// nitrate, ammonium), kg/m³ at the surface, read at full resolution (0.25° × 0.3125°, NGRID in grid.mjs) in the binary DAP2
// answer (.dods: about 27 MB per CHUNK of 8 time steps), PAR chunks at a time. Every value is coded
// at once in one byte (grid.mjs). Writes <DATA>/g/<run>/: the world maps and tiles at 0.5° × 0.625° (every second native
// point, as before), and n/<ty>_<tx>.bin, the native cells of each 10° tile with a margin of one cell ([step][row][column],
// ntileRange) for the detail and the 9-km downscaling on the page; <DATA>/arch/<run>/n<k>.bin, the native maps of all
// steps for the scores; and the "model" part of <DATA>/latest.json. Keeps only the newest run in g/. Prints one line per
// run; a failure leaves the last good run in place.
// Run: node scripts/geos_global.mjs [--force]
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { readFileSync as require_ } from 'node:fs';
import { GRID, NGRID, buildFilesCodes, decode, encode, ntileRange, tileCells } from './grid.mjs';
import { components } from './held.mjs';

export const KEEP_RUNS = 11;   // runs kept in data/arch for the scores (today's and the 10 before)
export const COLL = 'inst1_2d_hwl_Nx';
const BASE = 'https://opendap.nccs.nasa.gov/dods/GEOS-5/fp/0.25_deg/fcast/' + COLL;
export const STEP_H = 1, T0_H = -2;                       // hourly; the first step is 22 UTC the day before the run
export const DAYS = 5, CHUNK = 8, PAR = 3, BUILD_MIN = 30, TRIES = 6;   // 6 tries: waits of 10 to 50 s between them, 2.5 min in all (bad spells of over 30 s on 1 Jan 2027)
export const STEPS = (DAYS * 24 - T0_H) / STEP_H + 1;     // 123 hours on the page: 22 UTC the day before to 00 UTC on day 6
export const ALL_STEPS = (240 - T0_H) / STEP_H + 1;       // 243: all 10 days, for the scores
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..'), DATA = process.env.GB_DATA || path.join(ROOT, 'data');
const warn = m => { console.log('GEOS-FP global: ' + m); if (process.env.GITHUB_ACTIONS) console.log(`::warning title=GEOS-FP::${m}`); };

/** One request, tried again after a failure (timeoutS: seconds, or a function giving the seconds left). read(buffer) turns the answer into the result; an answer it cannot read counts as a
 *  failure too: the server sends no length, so a download cut short looks complete until it is read (1 Jan 2027: about one
 *  request in four was reset or cut, at random, and the same request was answered whole the next time). */
export async function get(url, timeoutS = 300, tries = 3, read = b => b.toString('utf8'), waitS = 10) {
  for (let i = 0; ; i++) {
    const s = typeof timeoutS === 'function' ? timeoutS() : timeoutS;   // outside the try: a time budget that has run out is not a failed request to wait and ask again for
    try { const r = await fetch(url, { signal: AbortSignal.timeout(s * 1e3), headers: { 'User-Agent': 'sea-haf-gb' } });
      const b = Buffer.from(await r.arrayBuffer()), head = b.subarray(0, 4000).toString('latin1');
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      if (/GrADS Data Server - error|^Error \{/m.test(head)) throw new Error(head.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').slice(0, 200));
      return read(b); }
    catch (e) { if (i >= tries - 1) throw e; await new Promise(r => setTimeout(r, waitS * 1e3 * (i + 1))); }
  }
}

/** The binary DAP2 answer (.dods) for one Grid variable [time][lat][lon] -> { data: Float32Array, nt, ny, nx, time, lat, lon }.
 *  After the text header and "Data:\n", each array is XDR: its length twice (int32, big-endian), then the values (float32 for
 *  the variable, float64 for the time, lat and lon maps). Values of 1e14 and more are GrADS' missing value (NaN here). */
export function parseDods(buf, name) {
  try { return readDods(buf, name); }
  catch (e) { throw e instanceof RangeError ? new Error(`answer cut short (${buf.length} bytes)`) : e; }
}
function readDods(buf, name) {
  const mark = buf.indexOf('\nData:\n'); if (mark < 0) throw new Error('no Data section in the answer');
  const dds = buf.subarray(0, mark).toString('latin1'), m = new RegExp(`Float32 ${name}\\[time = (\\d+)\\]\\[lat = (\\d+)\\]\\[lon = (\\d+)\\]`).exec(dds);
  if (!m) throw new Error(`no ${name} in the answer`);
  const [nt, ny, nx] = m.slice(1).map(Number), n = nt * ny * nx; let p = mark + 7;
  const len = () => { const a = buf.readInt32BE(p), b = buf.readInt32BE(p + 4); p += 8; if (a !== b) throw new Error('bad array header'); return a; };
  if (len() !== n) throw new Error('variable size does not match its header');
  const data = new Float32Array(n);
  for (let k = 0; k < n; k++, p += 4) { const v = buf.readFloatBE(p); data[k] = v >= 1e14 || !Number.isFinite(v) ? NaN : v; }
  const axis = want => { const c = len(); if (c !== want) throw new Error('map size does not match'); const a = new Array(c); for (let k = 0; k < c; k++, p += 8) a[k] = buf.readDoubleBE(p); return a; };
  const time = axis(nt), lat = axis(ny), lon = axis(nx);
  const miss = data.reduce((s, v) => s + (v !== v), 0); if (miss > n / 2) throw new Error(`${miss} of ${n} values missing (answer read wrongly?)`);
  return { data, nt, ny, nx, time, lat, lon };
}
/** The parts [a, b] (steps) of one run: each is read from dir when an earlier hourly run already got it, else from fetchOne(a, b) ->
 *  { codes: maps, max, time } and kept in dir (data/state is in the hourly data cache and not published), so that on a day with an
 *  unsteady server the run is put together over several hours. Stops after maxFail parts that could not be had; throws while
 *  any is missing. */
export async function collectParts(chunks, dir, fetchOne, par = PAR, maxFail = 3) {
  const got = new Array(chunks.length), todo = []; let fail = 0, err;
  await fs.mkdir(dir, { recursive: true });
  for (let c = 0; c < chunks.length; c++) { const [a, b] = chunks[c];
    try { const { max, time, size } = JSON.parse(await fs.readFile(path.join(dir, `${a}-${b}.json`), 'utf8')), u = zlib.inflateSync(await fs.readFile(path.join(dir, `${a}-${b}.bin`)));
      if (time.length !== b - a + 1 || u.length !== size * time.length) throw new Error('not whole');
      got[c] = { codes: time.map((_, t) => new Uint8Array(u.subarray(t * size, (t + 1) * size))), max, time }; }
    catch (e) { todo.push(c); } }
  const kept = chunks.length - todo.length;
  await Promise.all(Array.from({ length: par }, async () => { while (todo.length && fail < maxFail) { const c = todo.shift(), [a, b] = chunks[c];
    try { const P = await fetchOne(a, b); got[c] = P;
      await fs.writeFile(path.join(dir, `${a}-${b}.bin`), zlib.deflateSync(Buffer.concat(P.codes), { level: 6 }));
      await fs.writeFile(path.join(dir, `${a}-${b}.json`), JSON.stringify({ max: P.max, time: P.time, size: P.codes[0].length })); }   // last: marks the part as whole
    catch (e) { fail++; err = e; } } }));
  const n = got.filter(Boolean).length;
  if (n < chunks.length) throw new Error(`${n} of ${chunks.length} parts so far (${kept} from earlier runs), the next hourly run goes on: ${err?.message}${err?.cause?.code ? ' ' + err.cause.code : ''}`);
  if (kept) console.log(`GEOS-FP global: ${kept} of ${chunks.length} parts came from earlier hourly runs`);
  return got;
}
/** one parsed chunk -> its native maps coded in one byte each (µg/m³; checks that the answer is NGRID) */
export function toCodes(P) {
  const { lat0, dlat, ny, lon0, dlon, nx } = NGRID, near = (a, b) => Math.abs(a - b) < 1e-6;
  if (P.ny !== ny || P.nx !== nx) throw new Error(`answer is ${P.ny} × ${P.nx}, not ${ny} × ${nx}`);
  if (!near(P.lat[0], lat0) || !near(P.lat[1] - P.lat[0], dlat) || !near(P.lon[0], lon0) || !near(P.lon[1] - P.lon[0], dlon))
    throw new Error(`axes ${P.lat[0]}, ${P.lat[1]} / ${P.lon[0]}, ${P.lon[1]} are not the grid's`);
  const out = []; let mx = 0;
  for (let t = 0; t < P.nt; t++) { const u = new Uint8Array(ny * nx);
    for (let k = 0; k < ny * nx; k++) { const v = P.data[t * ny * nx + k] * 1e9; u[k] = encode(v >= 0 ? v : NaN); if (v > mx) mx = v; }   // kg/m³ -> µg/m³
    out.push(u); }
  return { codes: out, max: mx };
}
/** native map -> the world map of GRID (every second native point) */
export const coarse = u => { const out = new Uint8Array(GRID.ny * GRID.nx);
  for (let j = 0; j < GRID.ny; j++) for (let i = 0; i < GRID.nx; i++) out[j * GRID.nx + i] = u[2 * j * NGRID.nx + 2 * i]; return out; };
/** native maps (one per step) -> the detail file of tile [ty, tx] ([step][row][column], deflated) */
export function ntileFile(nat, ty, tx) {
  const { j0, j1, cols } = ntileRange(ty, tx), rows = j1 - j0 + 1, out = new Uint8Array(nat.length * rows * cols.length); let p = 0;
  for (const u of nat) for (let j = j0; j <= j1; j++) for (const i of cols) out[p++] = u[j * NGRID.nx + i];
  return zlib.deflateSync(out, { level: 9 });
}

/** GrADS time (days since 0001-01-01 in its calendar, which runs 2 days ahead of the proleptic Gregorian one) -> ms */
export const gradsMs = v => Math.round((v - 2 - 719162) * 864e5);
/** The run's time axis -> its times. A 00 UTC run starts T0_H hours from its 00 UTC and goes on every STEP_H hours. The
 *  server's axis now and then has a wrong value at a step whose data are fine (seen 14 Dec 2026: 5 of 81, e.g. 0031-01-11), so
 *  the times are taken from the run, and the axis must agree (within 10 min) at nine steps in ten. */
export function checkTimes(axis, r0, t0h = T0_H, dh = STEP_H) {
  const times = axis.map((_, k) => r0 + (t0h + k * dh) * 3600e3), bad = [];
  axis.forEach((t, k) => { if (!(Math.abs(t - times[k]) <= 600e3)) bad.push(k); });
  const good = bad.length <= axis.length / 10;
  return { good, bad, times, msg: good ? '' : `${bad.length} of ${axis.length} steps off (first: step ${bad[0]})` };
}
/** 00 UTC run dates (YYYYMMDD) listed by the server, newest first */
export const runsIn = html => [...new Set([...html.matchAll(new RegExp(COLL + '\\.(\\d{8})_00\\b', 'g'))].map(m => m[1]))].sort().reverse();

/** Writes the files of one run and the model part of latest.json; returns a summary.
 *  nat: native maps (Uint8Array on NGRID, one per step, all steps read); times: ms of each step. */
export async function writeRun(dataDir, run, times, nat) {
  const dir = path.join(dataDir, 'g', run), tmp = dir + '.tmp', page = nat.slice(0, STEPS), pageTimes = times.slice(0, STEPS);
  await fs.rm(tmp, { recursive: true, force: true }); await fs.mkdir(path.join(tmp, 't'), { recursive: true }); await fs.mkdir(path.join(tmp, 'n'), { recursive: true });
  const { steps, tiles } = buildFilesCodes(page.map(coarse)); let bytes = 0, nbytes = 0;
  for (let k = 0; k < steps.length; k++) { await fs.writeFile(path.join(tmp, `s${String(k).padStart(2, '0')}.bin`), steps[k]); bytes += steps[k].length; }
  for (const [k, b] of tiles) { await fs.writeFile(path.join(tmp, 't', `${k}.bin`), b); bytes += b.length; }
  for (let ty = 0; ty < 18; ty++) for (let tx = 0; tx < 36; tx++) { const b = ntileFile(page, ty, tx); await fs.writeFile(path.join(tmp, 'n', `${ty}_${tx}.bin`), b); nbytes += b.length; }
  await fs.rm(dir, { recursive: true, force: true }); await fs.rename(tmp, dir);
  for (const d of await fs.readdir(path.join(dataDir, 'g'))) if (d !== run) await fs.rm(path.join(dataDir, 'g', d), { recursive: true, force: true });
  // keep the native maps of the newest KEEP_RUNS runs (not published) so that scripts/pairs.mjs can score lead days 1-10
  const ad = path.join(dataDir, 'arch', run); await fs.rm(ad, { recursive: true, force: true }); await fs.mkdir(ad, { recursive: true });
  for (let k = 0; k < nat.length; k++) await fs.writeFile(path.join(ad, `n${String(k).padStart(2, '0')}.bin`), zlib.deflateSync(nat[k], { level: 6 }));
  await fs.writeFile(path.join(ad, 'times.json'), JSON.stringify(times));
  const old = (await fs.readdir(path.join(dataDir, 'arch'))).sort().reverse().slice(KEEP_RUNS);
  for (const d of old) await fs.rm(path.join(dataDir, 'arch', d), { recursive: true, force: true });
  const lp = path.join(dataDir, 'latest.json'), L = JSON.parse(await fs.readFile(lp, 'utf8').catch(() => '{}'));
  L.model = { name: 'GEOS-FP', run, built: Date.now(), times: pageTimes, stepH: STEP_H, coll: COLL, grid: GRID, ngrid: NGRID, dir: `g/${run}/`, enc: 'sqrt8', tile: 10,
    source: 'NASA GMAO GEOS-FP forecast, surface PM2.5 (pm25, total reconstructed dry), hourly instantaneous values; raw model, not corrected' };
  await fs.writeFile(lp, JSON.stringify(L));
  const avg = steps.reduce((a, b) => a + b.length, 0) / steps.length;
  return { steps: steps.length, tiles: tiles.size, mb: bytes / 1e6, nmb: nbytes / 1e6, avgStepKb: avg / 1e3 };
}

// ---- species fractions for the two-layer test (scripts/held.mjs; owner requests 14 Dec 2026): from the same run, the surface
// dust and sea salt PM2.5 (dusmass25, sssmass25) and sulphate (so4smass) at 0.5° × 0.625° (every second native point) every 3 h to
// the end of the page's 5 days, split with the run's own pm25 into the four groups of held.mjs components() (dust, sea salt,
// inorganic = 1.375 × SO4, carbon = the rest, scaled to add up to pm25). Stored as one byte per group fraction (0-254 = 0-1,
// 255 missing; carbon = 1 - the three) in <DATA>/arch/<run>/sp.bin (deflated [step][dust, salt, inorg][row][column]) and
// sp.json, kept with the archive for the scores; since 15 Dec 2026 also published per 10° tile in g/<run>/sp/ for the place panel
// (publishSpecies; the map does not change). pm25 itself is untouched. A
// failure only leaves the file out (the shadow test then runs without Layer 1 and with the default transport fraction).
const T_START = Date.now();
// retryH 2 and tries 3 since 26 Dec 2026 (they were 6 and 2): run 20261225 was tried at 18, 19, 02 and 08 UTC, each try stopped by one
// failed request (HTTP 502, 504, "fetch failed" twice), and stayed without species for its whole day on the page, while the same
// requests were answered in 14-20 s at 11 UTC. Every try is still held to budgetMin.
// retryH 0.75 since 2 Jan 2027 (the hourly runs start up to a minute apart, so "2 h" meant every third run): run 20270101 was tried 5 times in
// 9 h and every try was stopped by one reset request of its 15 ("fetch failed" after 22 s to 4 min). The requests answered are now
// kept (keep, below) and each hourly run asks only for the rest.
export const SP = { maxStartMin: 25, budgetMin: 12, retryH: 0.75, stride: 3, chunk: 10, tries: 3, maxFail: 3, grid: { lat0: -90, dlat: 0.5, ny: 361, lon0: -180, dlon: 0.625, nx: 576 },
  vars: ['dusmass25', 'sssmass25', 'so4smass'], groups: ['dust', 'salt', 'inorg'] };
/** the three group-fraction codes of one point from µg/m³ values ([255, 255, 255]: missing) */
export function spCodes(du, ss, so4, pm) {
  if (!(pm > 0) || ![du, ss, so4].every(Number.isFinite)) return [255, 255, 255];
  const c = components({ dusmass25: du, sssmass25: ss, so4smass: so4, pm25: pm });
  return SP.groups.map(g => Math.round(254 * Math.min(1, Math.max(0, c[g] / pm))));
}
/** keep: a folder for the answers already had (float32, deflated), so that a later try asks only for the rest; they are removed
 *  once the run's file is written. Without it nothing is kept. */
export async function writeSpecies(dataDir, run, natAt, times, nSteps = STEPS, keep = null) {
  const idx = []; for (let k = 0; k < Math.min(nSteps, times.length); k += SP.stride) idx.push(k);
  const { ny, nx } = SP.grid, N = ny * nx, chunks = []; for (let a = 0; a < idx.length; a += SP.chunk) chunks.push([a, Math.min(idx.length, a + SP.chunk) - 1]);
  const got = new Map(), deadline = Date.now() + SP.budgetMin * 60e3; let next = 0, fail = 0, err, kept = 0;
  const jobs = chunks.flatMap(c => SP.vars.map(v => [c, v])), fileOf = (v, a, b) => path.join(keep, `sp-${v}-${idx[a]}-${idx[b]}.bin`);
  if (keep) await fs.mkdir(keep, { recursive: true });
  // within a time budget, so that a slow server never holds up the hourly run (each request gets at most the time left)
  const left = () => { const s = (deadline - Date.now()) / 1e3; if (s < 10) throw new Error(`over the ${SP.budgetMin}-min budget`); return Math.min(300, s); };
  await Promise.all(Array.from({ length: PAR }, async () => { while (next < jobs.length && fail < SP.maxFail) { const [[a, b], v] = jobs[next++], n = (b - a + 1) * N;
    let data = null;
    if (keep) try { const u = zlib.inflateSync(await fs.readFile(fileOf(v, a, b))); if (u.length === 4 * n) { data = new Float32Array(u.buffer.slice(u.byteOffset, u.byteOffset + u.length)); kept++; } } catch (e) { /* not there or not whole: asked for */ }
    if (!data) try {
      const P = await get(`${BASE}/${COLL}.${run}_00.dods?${v}[${idx[a]}:${SP.stride}:${idx[b]}][0:2:720][0:2:1151]`, left, SP.tries, u => parseDods(u, v));
      if (P.ny !== ny || P.nx !== nx || P.nt !== b - a + 1) throw new Error(`${v}: answer ${P.nt} × ${P.ny} × ${P.nx}`);
      data = P.data;
      if (keep) { const f = fileOf(v, a, b); await fs.writeFile(f + '.tmp', zlib.deflateSync(Buffer.from(data.buffer, data.byteOffset, data.byteLength), { level: 1 })); await fs.rename(f + '.tmp', f); }
    } catch (e) { fail++; err = e; continue; }
    for (let t = 0; t < b - a + 1; t++) got.set(`${v}|${a + t}`, data.subarray(t * N, (t + 1) * N)); } }));
  if (got.size < idx.length * SP.vars.length) throw new Error(`${got.size} of ${idx.length * SP.vars.length} maps so far${keep ? ' (kept for the next try)' : ''}: ${err?.message}${err?.cause?.code ? ' ' + err.cause.code : ''}`);
  if (kept) console.log(`GEOS-FP global: run ${run}: ${kept} of ${jobs.length} species answers came from earlier tries`);
  const out = new Uint8Array(idx.length * 3 * N);
  for (let s = 0; s < idx.length; s++) {
    const nat = natAt(idx[s]), o = s * 3 * N; if (!nat) { out.fill(255, o, o + 3 * N); continue; }
    const [du, ss, so] = SP.vars.map(v => got.get(`${v}|${s}`));
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { const q = j * nx + i, pm = decode(nat[2 * j * NGRID.nx + 2 * i]);
      const c = spCodes(du[q] * 1e9, ss[q] * 1e9, so[q] * 1e9, pm); out[o + q] = c[0]; out[o + N + q] = c[1]; out[o + 2 * N + q] = c[2]; }
  }
  const ad = path.join(dataDir, 'arch', run); await fs.mkdir(ad, { recursive: true });
  await fs.writeFile(path.join(ad, 'sp.bin'), zlib.deflateSync(out, { level: 6 }));
  await fs.writeFile(path.join(ad, 'sp.json'), JSON.stringify({ grid: SP.grid, times: idx.map(k => times[k]), groups: SP.groups,
    code: 'fraction of pm25 = code / 254, 255 missing; carbon = 1 - dust - salt - inorg; layout [step][group][row][column]', vars: SP.vars }));
  if (keep) for (const f of await fs.readdir(keep).catch(() => [])) if (/^sp-/.test(f)) await fs.rm(path.join(keep, f), { force: true });
  return idx.length;
}
/** the species codes of one run ([step][group][row][column] on SP.grid = GRID) -> the published files of the place panel: per 10°
 *  tile, [cell (tileCells order)][step][dust, salt, inorg] deflated (owner, 15 Dec 2026: show what the PM2.5 is made of) */
export function spTiles(codes, nS) {
  const { ny, nx } = SP.grid, N = ny * nx, out = new Map();
  for (let ty = 0; ty < 18; ty++) for (let tx = 0; tx < 36; tx++) {
    const { rows, cols } = tileCells(ty, tx), u = new Uint8Array(rows.length * cols.length * nS * 3); let p = 0;
    for (const j of rows) for (const i of cols) for (let s = 0; s < nS; s++) for (let g = 0; g < 3; g++) u[p++] = codes[s * 3 * N + g * N + j * nx + i];
    out.set(`${ty}_${tx}`, zlib.deflateSync(u, { level: 9 }));
  }
  return out;
}
/** publishes the species of run (from data/arch/<run>/sp.bin) into data/g/<run>/sp/ while that run is the one on the page */
export async function publishSpecies(dataDir, run) {
  const ad = path.join(dataDir, 'arch', run), gd = path.join(dataDir, 'g', run);
  if (!(await fs.access(gd).then(() => true, () => false))) return 0;
  const meta = JSON.parse(await fs.readFile(path.join(ad, 'sp.json'), 'utf8')), codes = zlib.inflateSync(await fs.readFile(path.join(ad, 'sp.bin')));
  const tiles = spTiles(codes, meta.times.length), tmp = path.join(gd, 'sp.tmp');
  await fs.rm(tmp, { recursive: true, force: true }); await fs.mkdir(tmp, { recursive: true });
  for (const [k, b] of tiles) await fs.writeFile(path.join(tmp, `${k}.bin`), b);
  await fs.rm(path.join(gd, 'sp'), { recursive: true, force: true }); await fs.rename(tmp, path.join(gd, 'sp'));
  await fs.writeFile(path.join(gd, 'sp.json'), JSON.stringify({ times: meta.times, groups: meta.groups, layout: '[cell of tileCells][step][dust, salt, inorg], fraction = code / 254, 255 missing; carbon and the rest = 1 - the three' }));
  return tiles.size;
}
const speciesOf = async (dataDir, run, natAt, times) => {
  const t0 = Date.now();
  try { const n = await writeSpecies(dataDir, run, natAt, times, STEPS, path.join(dataDir, 'state', 'parts', run)), nt = await publishSpecies(dataDir, run);
    console.log(`GEOS-FP global: run ${run}: species fractions for the HELD shadow test, ${n} steps, ${((Date.now() - t0) / 1e3).toFixed(0)} s; published for the place panel: ${nt} tiles`); return true; }
  catch (e) { warn(`run ${run}: species fractions not built (the HELD shadow test runs without them): ${e.message}`); return false; }
};

async function main() {
  const force = process.argv.includes('--force');
  let runs; try { runs = runsIn(await get(`${BASE}/`, 60, TRIES)); } catch (e) { return warn(`cannot list the runs: ${e.message}`); }
  if (!runs.length) return warn('no 00 UTC run listed');
  const L = JSON.parse(await fs.readFile(path.join(DATA, 'latest.json'), 'utf8').catch(() => '{}'));
  // parts of a run not finished yet (collectParts); those of runs no longer tried are dropped
  const parts = path.join(DATA, 'state', 'parts');
  for (const d of await fs.readdir(parts).catch(() => [])) if (!runs.slice(0, 2).includes(d)) await fs.rm(path.join(parts, d), { recursive: true, force: true });
  for (const d of runs.slice(0, 2)) {
    // built already: skipped, unless the native detail files are missing (runs built before they were added) or the run was
    // built from another collection (the 3-h means before 14 Dec 2026)
    const have = L.model?.run && L.model.run >= d && L.model.coll === COLL && await fs.access(path.join(DATA, 'g', L.model.run, 'n')).then(() => true, () => false);
    if (!force && have) {
      // a run built before the species fractions were added: build them from the archived maps (once)
      const ad = path.join(DATA, 'arch', L.model.run), times = JSON.parse(await fs.readFile(path.join(ad, 'times.json'), 'utf8').catch(() => 'null'));
      // tried at most every SP.retryH hours (the mark is in data/state, which the data cache keeps every hour)
      const tp = path.join(DATA, 'state', 'species-try.json'), tries = JSON.parse(await fs.readFile(tp, 'utf8').catch(() => '{}'));
      if (times && Date.now() - (tries[L.model.run] || 0) > SP.retryH * 3600e3 && !(await fs.access(path.join(ad, 'sp.json')).then(() => true, () => false))) {
        await fs.mkdir(path.dirname(tp), { recursive: true }); await fs.writeFile(tp, JSON.stringify({ [L.model.run]: Date.now() }));
        const natAt = k => { try { return zlib.inflateSync(require_(path.join(ad, `n${String(k).padStart(2, '0')}.bin`))); } catch (e) { return null; } };
        if (await speciesOf(DATA, L.model.run, natAt, times) && process.env.GITHUB_OUTPUT) await fs.appendFile(process.env.GITHUB_OUTPUT, 'built=1\n');
      }
      // species built (now or before) but not yet published for the place panel (runs from before 15 Dec 2026): publish them
      if (await fs.access(path.join(ad, 'sp.json')).then(() => true, () => false) && !(await fs.access(path.join(DATA, 'g', L.model.run, 'sp.json')).then(() => true, () => false)))
        try { console.log(`GEOS-FP global: run ${L.model.run}: species published for the place panel, ${await publishSpecies(DATA, L.model.run)} tiles`); } catch (e) { warn(`run ${L.model.run}: species not published: ${e.message}`); }
      return console.log(`GEOS-FP global: run ${L.model.run} is the newest complete one already built`);
    }
    const t0 = Date.now();
    try {
      const info = await get(`${BASE}/${COLL}.${d}_00.ascii?time`, 60, TRIES), nt = +(/^time, \[(\d+)\]/m.exec(info)?.[1] || 0);
      if (nt < STEPS) { console.log(`GEOS-FP global: run ${d} has ${nt} time steps of ${STEPS} so far: trying the run before`); continue; }
      const want = Math.min(nt, ALL_STEPS), chunks = [];
      for (let a = 0; a < want; a += CHUNK) chunks.push([a, Math.min(want, a + CHUNK) - 1]);
      // PAR chunks at a time (a few connections, so that the 243 hours take about as long as the 81 means did)
      // at most BUILD_MIN minutes for the download (the step has 50 min in all)
      const left = () => { const s = BUILD_MIN * 60 - (Date.now() - t0) / 1e3; if (s < 10) throw new Error(`download over ${BUILD_MIN} min`); return Math.min(300, s); };
      const got = await collectParts(chunks, path.join(parts, d), async (a, b) => {
        const P = await get(`${BASE}/${COLL}.${d}_00.dods?pm25[${a}:${b}][0:720][0:1151]`, left, TRIES, u => parseDods(u, 'pm25'));
        if (P.nt !== b - a + 1) throw new Error(`answer has ${P.nt} steps, not ${b - a + 1}`);
        return { ...toCodes(P), time: P.time.map(gradsMs) }; });
      const nat = got.flatMap(g => g.codes), times = got.flatMap(g => g.time), mx = Math.max(...got.map(g => g.max));
      const r0 = Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8)), ok = checkTimes(times, r0);
      if (!ok.good) { await fs.rm(path.join(parts, d), { recursive: true, force: true }); throw new Error(`time axis does not fit the run: ${ok.msg}`); }
      if (ok.bad.length) console.log(`GEOS-FP global: run ${d}: the time axis has ${ok.bad.length} wrong value(s) (steps ${ok.bad.join(', ')}); times taken from the run`);
      times.splice(0, times.length, ...ok.times);
      const s = await writeRun(DATA, d, times, nat); await fs.rm(parts, { recursive: true, force: true });
      if (process.env.GITHUB_OUTPUT) await fs.appendFile(process.env.GITHUB_OUTPUT, 'built=1\n');   // the workflow saves the archive cache
      // the species fractions only while the step has time left; otherwise the next hourly run builds them from the archive
      if (Date.now() - T_START < SP.maxStartMin * 60e3) await speciesOf(DATA, d, k => nat[k], times);
      else console.log(`GEOS-FP global: run ${d}: species fractions left to the next run (step already ${((Date.now() - T_START) / 60e3).toFixed(0)} min)`);
      console.log(`GEOS-FP global: run ${d}: ${times.length} hours read (${s.steps} on the page) ${new Date(times[0]).toISOString().slice(0, 13)}Z – ${new Date(times.at(-1)).toISOString().slice(0, 13)}Z, ` +
        `world ${s.tiles} tiles ${s.mb.toFixed(1)} MB (a map ${s.avgStepKb.toFixed(0)} kB), native detail ${s.nmb.toFixed(1)} MB, highest ${mx.toFixed(0)} µg/m³, ${((Date.now() - t0) / 1e3).toFixed(0)} s`);
      return;
    } catch (e) { warn(`run ${d} not built: ${e.message}`); }
  }
}
if (import.meta.url === `file://${process.argv[1]}`) main().catch(e => warn(`failed: ${e.message}`));
