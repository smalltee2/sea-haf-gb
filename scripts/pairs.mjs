// Model-station pairs for the scores of FAH Global: every new OpenAQ value of the hour beside the GEOS-FP value of the same
// cell and time in each kept run (data/arch/<run>/, written by geos_global.mjs), by lead day.
//
// Matching: an OpenAQ time is taken as the end of its hour, so the value stands for t - 30 min. Hourly runs (from 14 Dec 2026,
// instantaneous values at whole hours): the model value is interpolated in time to t - 30 min, i.e. the mean of the values at
// the start and the end of the station's hour. Runs of 3-h means (before): the mean whose centre is nearest (within 1.5 h). The
// value is interpolated (bilinear) to the station from GEOS-FP's own 0.25° × 0.3125°
// grid: the base of the 9-km downscaling, which scripts/fit_downscale.mjs fits on these pairs. Lead day d = whole days from
// the run's 00 UTC to that time (d = 0 is the first day of the run, "day 1" in the scores). Model values come from the
// one-byte maps (step 1.5 µg/m³ at 35). Logs before 14 Dec 2026 10 UTC used the 0.5° cell instead (score.mjs skips them).
//
// Reads <DATA>/st/*.json (stations.mjs) and <DATA>/state/logged.json (newest time logged per location, so a value is logged
// once). Writes <DATA>/newpairs/pairs-<YYYYMMDD>-<HH>.csv.gz (UTC time of the run), moved to the "history" branch by the
// workflow. Columns: t (ISO, UTC, end of the hour), loc (OpenAQ location id), lat, lon, obs (µg/m³ as reported), b0-b9 (model
// µg/m³ by lead day, empty where no kept run covers the time).
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { NGRID, decode, bilinear } from './grid.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..'), DATA = process.env.GB_DATA || path.join(ROOT, 'data');
export const LEADS = 10;
const warn = m => { console.log('pairs: ' + m); if (process.env.GITHUB_ACTIONS) console.log(`::warning title=Pairs::${m}`); };

/** Index of the 3-h mean whose centre is nearest to time tc (ms), or -1 when none is within 1.5 h. */
export function stepAt(times, tc) {
  let best = -1, bd = Infinity;
  for (let k = 0; k < times.length; k++) { const d = Math.abs(times[k] - tc); if (d < bd) { bd = d; best = k; } }
  return bd <= 1.5 * 3600e3 ? best : -1;
}
/** The steps and weights that give the model value at time tc: [[k, w], ...], or null when the run does not cover tc.
 *  Hourly runs: linear in time between the two whole hours around tc; runs of 3-h means: the nearest mean (stepAt). */
export function weightsAt(times, tc) {
  if (times.length > 1 && times[1] - times[0] <= 3600e3 + 1) {
    const dt = times[1] - times[0], k = Math.floor((tc - times[0]) / dt);
    if (k < 0 || k >= times.length) return null;
    const f = (tc - times[k]) / dt; if (f < 1e-9) return [[k, 1]]; if (k + 1 >= times.length) return null;
    return [[k, 1 - f], [k + 1, f]];
  }
  const k = stepAt(times, tc); return k < 0 ? null : [[k, 1]];
}
/** Lead day of time tc in the run of date 'YYYYMMDD' (00 UTC). */
export const leadDay = (run, tc) => Math.floor((tc - Date.UTC(+run.slice(0, 4), +run.slice(4, 6) - 1, +run.slice(6, 8))) / 864e5);

/** rows [lat, lon, v, minutes, id] (new ones only), runs [{ run, times, maps: k -> Uint8Array }] -> CSV lines */
export function pairRows(rows, runs) {
  const out = [];
  for (const [lat, lon, v, min, id] of rows) {
    const t = min * 60e3, tc = t - 30 * 60e3, m = new Array(LEADS).fill('');
    for (const r of runs) {
      const d = leadDay(r.run, tc); if (d < 0 || d >= LEADS || m[d] !== '') continue;
      const ws = weightsAt(r.times, tc); if (!ws) continue;
      let val = 0;
      for (const [k, w] of ws) { const map = r.maps(k), v = map && bilinear((j, i) => decode(map[j * NGRID.nx + i]), lat, lon); if (v == null) { val = null; break; } val += w * v; }
      if (val != null) m[d] = Math.round(val * 10) / 10;
    }
    if (m.every(x => x === '')) continue;
    out.push([new Date(t).toISOString().slice(0, 16) + 'Z', id, lat, lon, v, ...m].join(','));
  }
  return out;
}

async function loadRuns() {
  const runs = [], arch = path.join(DATA, 'arch');
  for (const run of await fs.readdir(arch).catch(() => [])) {
    const dir = path.join(arch, run), times = JSON.parse(await fs.readFile(path.join(dir, 'times.json'), 'utf8').catch(() => 'null'));
    if (!times || !(await fs.access(path.join(dir, 'n00.bin')).then(() => true, () => false))) continue;   // runs kept before the native maps
    const cache = new Map();
    for (let k = 0; k < times.length; k++) { const b = await fs.readFile(path.join(dir, `n${String(k).padStart(2, '0')}.bin`)).catch(() => null); if (b) cache.set(k, zlib.inflateSync(b)); }
    runs.push({ run, times, maps: k => cache.get(k) });
  }
  return runs.sort((a, b) => (a.run < b.run ? 1 : -1));
}

async function main() {
  const now = Date.now(), stDir = path.join(DATA, 'st'), sp = path.join(DATA, 'state', 'logged.json');
  const files = (await fs.readdir(stDir).catch(() => [])).filter(f => f.endsWith('.json'));
  if (!files.length) return warn('no station files');
  const logged = JSON.parse(await fs.readFile(sp, 'utf8').catch(() => '{}')), fresh = [];
  for (const f of files) for (const r of JSON.parse(await fs.readFile(path.join(stDir, f), 'utf8'))) if (!(logged[r[4]] >= r[3])) fresh.push(r);
  const runs = await loadRuns(); if (!runs.length) return warn('no model run kept');
  const lines = pairRows(fresh, runs);
  for (const r of fresh) logged[r[4]] = r[3];
  for (const id of Object.keys(logged)) if (now - logged[id] * 60e3 > 7 * 864e5) delete logged[id];   // gone a week: forget
  if (lines.length) {
    const od = path.join(DATA, 'newpairs'), stamp = new Date(now).toISOString().slice(0, 13).replace(/[-T]/g, '').replace(/^(\d{8})(\d{2})$/, '$1-$2');
    await fs.mkdir(od, { recursive: true });
    // a second run in the same UTC hour (its file not pushed yet) appends a gzip member without the header, never overwrites
    const of = path.join(od, `pairs-${stamp}.csv.gz`), had = await fs.stat(of).then(() => true, () => false);
    await fs.appendFile(of, zlib.gzipSync((had ? '' : 't,loc,lat,lon,obs,' + [...Array(LEADS).keys()].map(d => 'b' + d).join(',') + '\n') + lines.join('\n') + '\n'));
  }
  await fs.mkdir(path.dirname(sp), { recursive: true }); await fs.writeFile(sp, JSON.stringify(logged));
  const per = [...Array(LEADS).keys()].map(d => lines.filter(l => l.split(',')[5 + d] !== '').length);
  console.log(`pairs: ${fresh.length} new station values, ${lines.length} paired (by lead day ${per.join('/')}), runs ${runs.map(r => r.run).join(' ')}`);
}
if (import.meta.url === `file://${process.argv[1]}`) main().catch(e => warn(`failed: ${e.message}`));
