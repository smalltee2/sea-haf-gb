// NASA GEOS-FP aerosol forecast over the whole globe, surface PM2.5, for SEA-HAF GB (phase 1: the raw model, no correction).
// Source: the public OPeNDAP (GrADS Data Server) of NASA NCCS, no key:
//   https://opendap.nccs.nasa.gov/dods/GEOS-5/fp/0.25_deg/fcast/tavg3_2d_aer_Nx/tavg3_2d_aer_Nx.<YYYYMMDD>_00
// The 00 UTC run reaches 10 days in 3-h means (the first one 21–00 UTC of the day before): all of it is read and kept for the
// scores (data/arch), the page shows the first DAYS days (days 6-10 go on the page only if the scores show they are worth it).
// Variable pm25 ("total reconstructed dry particulate matter < 2.5 microns": dust, sea salt, black and organic carbon, sulphate,
// nitrate, ammonium), kg/m³ at the surface, read with a stride of 2 (see scripts/grid.mjs), in chunks of CHUNK time steps
// (each answer is about 20 MB of text). Writes <DATA>/g/<run>/ (the files of grid.mjs) and the "model" part of
// <DATA>/latest.json; keeps only the newest run. Prints one line per run; a failure leaves the last good run in place.
// Run: node scripts/geos_global.mjs [--force]
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { GRID, buildFiles, encode } from './grid.mjs';

const buildStep = f => { const u = new Uint8Array(f.length); for (let k = 0; k < f.length; k++) u[k] = encode(f[k]); return zlib.deflateSync(u, { level: 9 }); };

export const KEEP_RUNS = 11;   // runs kept in data/arch for the scores (today's and the 10 before)
const BASE = 'https://opendap.nccs.nasa.gov/dods/GEOS-5/fp/0.25_deg/fcast/tavg3_2d_aer_Nx';
export const DAYS = 5, CHUNK = 8, STEPS = DAYS * 8 + 1;   // 41 three-hour means on the page: 22:30 the day before to 22:30 on day 5
export const ALL_STEPS = 81;                              // all 10 days, for the scores
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..'), DATA = process.env.GB_DATA || path.join(ROOT, 'data');
const warn = m => { console.log('GEOS-FP global: ' + m); if (process.env.GITHUB_ACTIONS) console.log(`::warning title=GEOS-FP::${m}`); };

async function get(url, timeoutS = 300, tries = 3) {
  for (let i = 0; ; i++) {
    try { const r = await fetch(url, { signal: AbortSignal.timeout(timeoutS * 1e3), headers: { 'User-Agent': 'sea-haf-gb' } });
      const t = await r.text(); if (!r.ok) throw new Error(`HTTP ${r.status}`); if (/GrADS Data Server - error|^Error \{/m.test(t)) throw new Error(t.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').slice(0, 200)); return t; }
    catch (e) { if (i >= tries - 1) throw e; await new Promise(r => setTimeout(r, 10e3 * (i + 1))); }
  }
}

/** GrADS time (days since 0001-01-01 in its calendar, which runs 2 days ahead of the proleptic Gregorian one) -> ms */
export const gradsMs = v => Math.round((v - 2 - 719162) * 864e5);
/** 00 UTC run dates (YYYYMMDD) listed by the server, newest first */
export const runsIn = html => [...new Set([...html.matchAll(/tavg3_2d_aer_Nx\.(\d{8})_00\b/g)].map(m => m[1]))].sort().reverse();

/** The text answer of an OPeNDAP .ascii request for one 3-D variable -> { data: Float64Array [t][y][x], nt, ny, nx, time, lat, lon }
 *  (the same reader as SEA-HAF's scripts/geosfp.mjs; values of 1e14 and more are GrADS' missing value) */
export function parseAscii(txt, name) {
  const lines = txt.split('\n'), head = new RegExp(`^${name}, \\[(\\d+)\\]\\[(\\d+)\\]\\[(\\d+)\\]`);
  let i = lines.findIndex(l => head.test(l)); if (i < 0) throw new Error(`no ${name} in the answer`);
  const [, nt, ny, nx] = head.exec(lines[i]).map(Number), data = new Float64Array(nt * ny * nx).fill(NaN);
  for (i++; i < lines.length && !/^\w+, \[\d+\]/.test(lines[i]); i++) {
    const m = /^\[(\d+)\]\[(\d+)\], (.*)$/.exec(lines[i].trim()); if (!m) continue;
    const t = +m[1], y = +m[2], v = m[3].split(',').map(Number); if (v.length !== nx) throw new Error(`row [${t}][${y}] has ${v.length} values, not ${nx}`);
    for (let x = 0; x < nx; x++) data[(t * ny + y) * nx + x] = v[x] >= 1e14 || !Number.isFinite(v[x]) ? NaN : v[x];
  }
  const axis = n => { const k = lines.findIndex(l => l.startsWith(`${n}, [`)); return k < 0 ? null : lines[k + 1].split(',').map(Number); };
  const miss = data.reduce((n, v) => n + (v !== v), 0); if (miss > data.length / 2) throw new Error(`${miss} of ${data.length} values missing (answer read wrongly?)`);
  return { data, nt, ny, nx, time: axis('time'), lat: axis('lat'), lon: axis('lon') };
}

/** One parsed chunk -> its fields in µg/m³ on GRID (checks that the answer is the grid we asked for). */
export function toFields(P) {
  const { lat0, dlat, ny, lon0, dlon, nx } = GRID, near = (a, b) => Math.abs(a - b) < 1e-6;
  if (P.ny !== ny || P.nx !== nx) throw new Error(`answer is ${P.ny} × ${P.nx}, not ${ny} × ${nx}`);
  if (!near(P.lat[0], lat0) || !near(P.lat[1] - P.lat[0], dlat) || !near(P.lon[0], lon0) || !near(P.lon[1] - P.lon[0], dlon))
    throw new Error(`axes ${P.lat[0]}, ${P.lat[1]} / ${P.lon[0]}, ${P.lon[1]} are not the grid's`);
  const out = []; for (let t = 0; t < P.nt; t++) { const f = new Float32Array(ny * nx);
    for (let k = 0; k < ny * nx; k++) { const v = P.data[t * ny * nx + k]; f[k] = v >= 0 ? v * 1e9 : NaN; }   // kg/m³ -> µg/m³
    out.push(f); }
  return out;
}

/** Writes the files of one run and the model part of latest.json; returns a summary. */
export async function writeRun(dataDir, run, times, fields) {
  const dir = path.join(dataDir, 'g', run), tmp = dir + '.tmp';
  await fs.rm(tmp, { recursive: true, force: true }); await fs.mkdir(path.join(tmp, 't'), { recursive: true });
  const { steps, tiles } = buildFiles(fields.slice(0, STEPS)), pageTimes = times.slice(0, STEPS); let bytes = 0;
  for (let k = 0; k < steps.length; k++) { await fs.writeFile(path.join(tmp, `s${String(k).padStart(2, '0')}.bin`), steps[k]); bytes += steps[k].length; }
  for (const [k, b] of tiles) { await fs.writeFile(path.join(tmp, 't', `${k}.bin`), b); bytes += b.length; }
  await fs.rm(dir, { recursive: true, force: true }); await fs.rename(tmp, dir);
  for (const d of await fs.readdir(path.join(dataDir, 'g'))) if (d !== run) await fs.rm(path.join(dataDir, 'g', d), { recursive: true, force: true });
  // keep the maps of the newest KEEP_RUNS runs (not published) so that scripts/pairs.mjs can score lead days 1-5 against the stations
  const ad = path.join(dataDir, 'arch', run); await fs.rm(ad, { recursive: true, force: true }); await fs.mkdir(ad, { recursive: true });
  for (let k = 0; k < fields.length; k++) await fs.writeFile(path.join(ad, `s${String(k).padStart(2, '0')}.bin`), k < steps.length ? steps[k] : buildStep(fields[k]));
  await fs.writeFile(path.join(ad, 'times.json'), JSON.stringify(times));
  const old = (await fs.readdir(path.join(dataDir, 'arch'))).sort().reverse().slice(KEEP_RUNS);
  for (const d of old) await fs.rm(path.join(dataDir, 'arch', d), { recursive: true, force: true });
  const lp = path.join(dataDir, 'latest.json'), L = JSON.parse(await fs.readFile(lp, 'utf8').catch(() => '{}'));
  L.model = { name: 'GEOS-FP', run, built: Date.now(), times: pageTimes, grid: GRID, dir: `g/${run}/`, enc: 'sqrt8', tile: 10,
    source: 'NASA GMAO GEOS-FP forecast, surface PM2.5 (pm25, total reconstructed dry), 3-h means; raw model, not corrected' };
  await fs.writeFile(lp, JSON.stringify(L));
  const avg = steps.reduce((a, b) => a + b.length, 0) / steps.length;
  return { steps: steps.length, tiles: tiles.size, mb: bytes / 1e6, avgStepKb: avg / 1e3 };
}

async function main() {
  const force = process.argv.includes('--force');
  let runs; try { runs = runsIn(await get(`${BASE}/`, 60)); } catch (e) { return warn(`cannot list the runs: ${e.message}`); }
  if (!runs.length) return warn('no 00 UTC run listed');
  const L = JSON.parse(await fs.readFile(path.join(DATA, 'latest.json'), 'utf8').catch(() => '{}'));
  for (const d of runs.slice(0, 2)) {
    if (!force && L.model?.run && L.model.run >= d) return console.log(`GEOS-FP global: run ${L.model.run} is the newest complete one already built`);
    const t0 = Date.now();
    try {
      const info = await get(`${BASE}/tavg3_2d_aer_Nx.${d}_00.ascii?time`, 60), nt = +(/^time, \[(\d+)\]/m.exec(info)?.[1] || 0);
      if (nt < STEPS) { console.log(`GEOS-FP global: run ${d} has ${nt} time steps of ${STEPS} so far: trying the run before`); continue; }
      const fields = [], times = [];
      const want = Math.min(nt, ALL_STEPS);
      for (let a = 0; a < want; a += CHUNK) { const b = Math.min(want, a + CHUNK) - 1;
        const P = parseAscii(await get(`${BASE}/tavg3_2d_aer_Nx.${d}_00.ascii?pm25[${a}:${b}][0:2:720][0:2:1151]`), 'pm25');
        fields.push(...toFields(P)); times.push(...P.time.map(gradsMs)); }
      const r0 = Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8));
      if (!(times[0] >= r0 - 6 * 3600e3 && times[0] <= r0 + 3 * 3600e3)) throw new Error(`first time ${new Date(times[0]).toISOString()} does not fit the run`);
      // the axis is printed with few digits, so a time can be off by a few minutes: allow 10 min, then snap to 3-h steps
      const bad = times.findIndex((t, k) => k && Math.abs(t - times[k - 1] - 3 * 3600e3) > 600e3);
      if (bad > 0) throw new Error(`time steps are not 3 h apart: step ${bad} ${new Date(times[bad - 1]).toISOString()} -> ${new Date(times[bad]).toISOString()}`);
      times[0] = Math.round(times[0] / 1800e3) * 1800e3; for (let k = 1; k < times.length; k++) times[k] = times[0] + k * 3 * 3600e3;
      const s = await writeRun(DATA, d, times, fields);
      let mx = 0; for (const f of fields) for (const v of f) if (v > mx) mx = v;
      console.log(`GEOS-FP global: run ${d}: ${s.steps} 3-h means ${new Date(times[0]).toISOString().slice(0, 13)}Z – ${new Date(times.at(-1)).toISOString().slice(0, 13)}Z, ` +
        `${s.tiles} tiles, ${s.mb.toFixed(1)} MB (a map ${s.avgStepKb.toFixed(0)} kB), highest ${mx.toFixed(0)} µg/m³, ${((Date.now() - t0) / 1e3).toFixed(0)} s`);
      return;
    } catch (e) { warn(`run ${d} not built: ${e.message}`); }
  }
}
if (import.meta.url === `file://${process.argv[1]}`) main().catch(e => warn(`failed: ${e.message}`));
