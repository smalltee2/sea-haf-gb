// Weather observations beside the ECMWF weather layers, for a measured correction later (owner, 14 Dec 2026: correct all of it
// with measurements). Logging only: nothing on the page uses these yet. A correction is fitted and tested on these logs
// (bias, RMSE, and for rain the hours caught and false alarms) before it is proposed (CLAUDE.md rules 6 and 7).
//
// Source: the METAR reports of the airports of the world, the current cache of the Aviation Weather Center (NOAA,
// aviationweather.gov, one gzip CSV, no key), read once an hour. Each report newer than the one already logged for its station
// is written beside the ECMWF values of the run on the page (data/w/, written by ecmwf_global.py), bilinear on the 0.25° grid:
// temperature and wind interpolated in time to the report, rain the mean rate of the 3-h interval holding it.
//
// Writes <DATA>/newwx/wxpairs-<YYYYMMDD>-<HH>.csv.gz, moved to the "history" branch (wx/) by the workflow. Columns: t (ISO, UTC,
// time of the report), id (ICAO), lat, lon, elev (m), obs_t (°C), obs_ws (m/s), obs_wd (degrees from, empty if variable),
// obs_p1 (mm in the last hour where reported, mostly North America), run (ECMWF run, YYYYMMDDHH), lead (h), mod_t (°C),
// mod_u, mod_v (m/s), mod_r (mm/h). State: <DATA>/state/wxlogged.json (newest report time per station).
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..'), DATA = process.env.GB_DATA || path.join(ROOT, 'data');
const URL_METAR = 'https://aviationweather.gov/data/cache/metars.cache.csv.gz';
const warn = m => { console.log('weather obs: ' + m); if (process.env.GITHUB_ACTIONS) console.log(`::warning title=Weather obs::${m}`); };
const KT = 0.514444, INCH = 25.4, H = 3600e3;

/** the METAR cache CSV -> [{ id, t (ms), lat, lon, elev, T, ws, wd, p1 }] (reports without a position or time left out) */
export function parseMetar(text) {
  const lines = text.split(/\r?\n/), h = lines.findIndex(l => l.startsWith('raw_text,'));
  if (h < 0) throw new Error('no header line in the METAR cache');
  const cols = lines[h].split(','), ix = n => cols.indexOf(n), out = [];
  const c = { id: ix('station_id'), t: ix('observation_time'), lat: ix('latitude'), lon: ix('longitude'), T: ix('temp_c'), wd: ix('wind_dir_degrees'), ws: ix('wind_speed_kt'), p: ix('precip_in'), el: ix('elevation_m') };
  if (c.id < 0 || c.t < 0 || c.lat < 0 || c.lon < 0) throw new Error('METAR columns not found');
  const num = s => (s == null || s === '' || !Number.isFinite(+s) ? null : +s);
  for (let k = h + 1; k < lines.length; k++) {
    if (!lines[k]) continue;
    // the first column (the raw report) has no commas; the rest are plain values
    const f = lines[k].split(','); if (f.length < cols.length - 2) continue;
    const t = Date.parse(f[c.t]), lat = num(f[c.lat]), lon = num(f[c.lon]); if (!Number.isFinite(t) || lat == null || lon == null) continue;
    const ws = num(f[c.ws]), wd = num(f[c.wd]), p = c.p >= 0 ? num(f[c.p]) : null;
    out.push({ id: f[c.id], t, lat, lon, elev: c.el >= 0 ? num(f[c.el]) : null, T: num(f[c.T]), ws: ws == null ? null : ws * KT, wd: wd == null || ws === 0 ? null : wd, p1: p == null ? null : p * INCH });
  }
  return out;
}

/** bilinear value at (lat, lon) on the 0.25° world grid G of one-byte codes, null where a corner is missing */
export function bilin(codes, G, lat, lon, dec) {
  const fy = (lat - G.lat0) / G.dlat, L = ((((lon + 180) % 360) + 360) % 360) - 180, fx = (L - G.lon0) / G.dlon;
  const j = Math.max(0, Math.min(G.ny - 2, Math.floor(fy))), i = Math.floor(fx), wy = Math.min(1, Math.max(0, fy - j)), wx = fx - i;
  const i0 = ((i % G.nx) + G.nx) % G.nx, i1 = (i0 + 1) % G.nx, g = (jj, ii) => dec(codes[jj * G.nx + ii]);
  const a = g(j, i0), b = g(j, i1), c = g(j + 1, i0), d = g(j + 1, i1);
  if (a == null || b == null || c == null || d == null) return null;
  return (a * (1 - wx) + b * wx) * (1 - wy) + (c * (1 - wx) + d * wx) * wy;
}
export const tDec = c => (c === 255 ? null : c / 2 - 60), rDec = c => (c === 255 ? null : (c / 40) ** 2), uDec = c => (c === 255 ? null : (c - 127) / 2);

/** steps and weights in time: instantaneous fields (t, u, v) between the two steps around tc; rain: the interval holding tc */
export function timeWeights(times, tc) {
  const h = (tc - times[0]) / (times[1] - times[0]), k = Math.floor(h), f = h - k;
  const inst = k < 0 || k >= times.length || (k === times.length - 1 && f > 0) ? null : f === 0 ? [[k, 1]] : [[k, 1 - f], [k + 1, f]];
  const kr = Math.ceil(h - 1e-9), rain = kr >= 1 && kr < times.length ? kr : null;
  return { inst, rain };
}

async function main() {
  const L = JSON.parse(await fs.readFile(path.join(DATA, 'latest.json'), 'utf8').catch(() => '{}')), w = L.wx;
  if (!w) return warn('no ECMWF run in latest.json: nothing logged');
  let rep;
  try {
    const r = await fetch(URL_METAR, { headers: { 'User-Agent': 'sea-haf-gb-pipeline' }, signal: AbortSignal.timeout(90e3) });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const buf = Buffer.from(await r.arrayBuffer());
    rep = parseMetar((buf[0] === 0x1f && buf[1] === 0x8b ? zlib.gunzipSync(buf) : buf).toString('utf8'));
  } catch (e) { return warn(`METAR cache not read: ${e.message}`); }
  const sp = path.join(DATA, 'state', 'wxlogged.json'), seen = JSON.parse(await fs.readFile(sp, 'utf8').catch(() => '{}'));
  const wd = path.join(DATA, w.dir), cache = new Map();
  const maps = async (kind, k) => { const key = kind + k; if (!cache.has(key)) cache.set(key, fs.readFile(path.join(wd, `${kind}${String(k).padStart(2, '0')}.bin`)).then(b => zlib.inflateSync(b)).catch(() => null)); return cache.get(key); };
  const at = async (kind, ws, lat, lon, dec) => { let v = 0; for (const [k, f] of ws) { const m = await maps(kind, k); const x = m && bilin(m, w.grid, lat, lon, dec); if (x == null) return null; v += f * x; } return v; };
  const run0 = Date.UTC(+w.run.slice(0, 4), +w.run.slice(4, 6) - 1, +w.run.slice(6, 8), +w.run.slice(8, 10)), now = Date.now(), rows = [];
  const r1 = v => (v == null ? '' : Math.round(v * 10) / 10);
  for (const o of rep) {
    if (o.t > now + 600e3 || o.t < now - 3 * H || (seen[o.id] && seen[o.id] >= o.t)) continue;
    const tw = timeWeights(w.times, o.t); if (!tw.inst) continue;
    const mt = await at('t', tw.inst, o.lat, o.lon, tDec), mu = w.wind ? await at('u', tw.inst, o.lat, o.lon, uDec) : null, mv = w.wind ? await at('v', tw.inst, o.lat, o.lon, uDec) : null;
    const mr = tw.rain == null ? null : await at('r', [[tw.rain, 1]], o.lat, o.lon, rDec);
    if (mt == null && mu == null) continue;
    seen[o.id] = o.t;
    rows.push([new Date(o.t).toISOString().slice(0, 16) + 'Z', o.id, o.lat, o.lon, o.elev ?? '', r1(o.T), r1(o.ws), o.wd ?? '', r1(o.p1), w.run, Math.round((o.t - run0) / H), r1(mt), r1(mu), r1(mv), mr == null ? '' : Math.round(mr * 100) / 100].join(','));
  }
  for (const k of Object.keys(seen)) if (seen[k] < now - 2 * 864e5) delete seen[k];
  await fs.mkdir(path.dirname(sp), { recursive: true }); await fs.writeFile(sp, JSON.stringify(seen));
  if (!rows.length) return console.log(`weather obs: ${rep.length} reports, none new`);
  const od = path.join(DATA, 'newwx'), stamp = new Date(now).toISOString().slice(0, 13).replace(/[-T]/g, '').replace(/^(\d{8})(\d{2})$/, '$1-$2');
  await fs.mkdir(od, { recursive: true });
  const head = 't,id,lat,lon,elev,obs_t,obs_ws,obs_wd,obs_p1,run,lead,mod_t,mod_u,mod_v,mod_r';
  // a second run in the same UTC hour (its file not pushed yet) appends a gzip member without the header, never overwrites
  const of = path.join(od, `wxpairs-${stamp}.csv.gz`), had = await fs.stat(of).then(() => true, () => false);
  await fs.appendFile(of, zlib.gzipSync((had ? '' : head + '\n') + rows.join('\n') + '\n'));
  console.log(`weather obs: ${rep.length} METAR reports, ${rows.length} new beside ECMWF run ${w.run}`);
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch(e => warn(e.message));
