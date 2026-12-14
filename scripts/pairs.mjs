// Model-station pairs for the scores of SEA-HAF GB: every new OpenAQ value of the hour beside the GEOS-FP value of the same
// cell and time in each kept run (data/arch/<run>/, written by geos_global.mjs), by lead day.
//
// Matching: an OpenAQ time is taken as the end of its hour, so the value stands for t - 30 min; the model value is that of the
// 3-h mean whose centre is nearest (within 1.5 h) at the station's nearest grid cell. Lead day d = whole days from the run's
// 00 UTC to that time (d = 0 is the first day of the run, "day 1" in the scores). Model values come from the page's one-byte
// maps (step 1.5 µg/m³ at 35): the same values the page shows.
//
// Reads <DATA>/st/*.json (stations.mjs) and <DATA>/state/logged.json (newest time logged per location, so a value is logged
// once). Writes <DATA>/newpairs/pairs-<YYYYMMDD>-<HH>.csv.gz (UTC time of the run), moved to the "history" branch by the
// workflow. Columns: t (ISO, UTC, end of the hour), loc (OpenAQ location id), lat, lon, obs (µg/m³ as reported), d0-d4 (model
// µg/m³ by lead day, empty where no kept run covers the time).
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { GRID, cellOf, decode } from './grid.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..'), DATA = process.env.GB_DATA || path.join(ROOT, 'data');
export const LEADS = 10;
const warn = m => { console.log('pairs: ' + m); if (process.env.GITHUB_ACTIONS) console.log(`::warning title=Pairs::${m}`); };

/** Index of the 3-h mean whose centre is nearest to time tc (ms), or -1 when none is within 1.5 h. */
export function stepAt(times, tc) {
  let best = -1, bd = Infinity;
  for (let k = 0; k < times.length; k++) { const d = Math.abs(times[k] - tc); if (d < bd) { bd = d; best = k; } }
  return bd <= 1.5 * 3600e3 ? best : -1;
}
/** Lead day of time tc in the run of date 'YYYYMMDD' (00 UTC). */
export const leadDay = (run, tc) => Math.floor((tc - Date.UTC(+run.slice(0, 4), +run.slice(4, 6) - 1, +run.slice(6, 8))) / 864e5);

/** rows [lat, lon, v, minutes, id] (new ones only), runs [{ run, times, maps: k -> Uint8Array }] -> CSV lines */
export function pairRows(rows, runs) {
  const out = [];
  for (const [lat, lon, v, min, id] of rows) {
    const t = min * 60e3, tc = t - 30 * 60e3, [j, i] = cellOf(lat, lon), m = new Array(LEADS).fill('');
    for (const r of runs) {
      const d = leadDay(r.run, tc); if (d < 0 || d >= LEADS || m[d] !== '') continue;
      const k = stepAt(r.times, tc); if (k < 0) continue;
      const map = r.maps(k); if (!map) continue;
      const val = decode(map[j * GRID.nx + i]); if (val != null) m[d] = Math.round(val * 10) / 10;
    }
    if (m.every(x => x === '')) continue;
    out.push([new Date(t).toISOString().slice(0, 16) + 'Z', id, lat, lon, v, ...m].join(','));
  }
  return out;
}

async function loadRuns() {
  const runs = [], arch = path.join(DATA, 'arch'), names = await fs.readdir(arch).catch(() => []);
  const L = JSON.parse(await fs.readFile(path.join(DATA, 'latest.json'), 'utf8').catch(() => '{}'));
  const dirs = names.map(n => ({ run: n, dir: path.join(arch, n), times: null }));
  // the published run before it was archived (the first runs after this script was added)
  if (L.model?.run && !names.includes(L.model.run)) dirs.push({ run: L.model.run, dir: path.join(DATA, 'g', L.model.run), times: L.model.times });
  for (const d of dirs) {
    const times = d.times || JSON.parse(await fs.readFile(path.join(d.dir, 'times.json'), 'utf8').catch(() => 'null')); if (!times) continue;
    const cache = new Map();
    runs.push({ run: d.run, times, maps: k => cache.get(k) });
    for (let k = 0; k < times.length; k++) {
      const b = await fs.readFile(path.join(d.dir, `s${String(k).padStart(2, '0')}.bin`)).catch(() => null);
      if (b) cache.set(k, zlib.inflateSync(b));
    }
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
    await fs.writeFile(path.join(od, `pairs-${stamp}.csv.gz`), zlib.gzipSync('t,loc,lat,lon,obs,' + [...Array(LEADS).keys()].map(d => 'd' + d).join(',') + '\n' + lines.join('\n') + '\n'));
  }
  await fs.mkdir(path.dirname(sp), { recursive: true }); await fs.writeFile(sp, JSON.stringify(logged));
  const per = [...Array(LEADS).keys()].map(d => lines.filter(l => l.split(',')[5 + d] !== '').length);
  console.log(`pairs: ${fresh.length} new station values, ${lines.length} paired (by lead day ${per.join('/')}), runs ${runs.map(r => r.run).join(' ')}`);
}
if (import.meta.url === `file://${process.argv[1]}`) main().catch(e => warn(`failed: ${e.message}`));
