// Active fires of the last 24 h from NASA FIRMS (owner, 15 Dec 2026: a fire hotspot layer on the page). Observations shown as
// reported, never used by the model or a correction (CLAUDE.md rule 6).
//
// Source: the FIRMS area API, whole world, VIIRS 375 m near-real-time of the three satellites (S-NPP, NOAA-20, NOAA-21). The
// key is the repository secret FIRMS_MAP_KEY, read from process.env only; without it the step logs one line and stops (the
// layer then says there are no fire data). Detections of low confidence are left out. Read at most once in 55 min; the last two UTC days are asked for and cut to the last 24 h.
//
// Writes (only what the page reads; the folder is replaced as a whole, through fires.tmp):
//   <DATA>/fires/w.json        { built, from, to, n, cells: [[lat, lon, count, frp sum (MW)]] } on 1° cells (centres), for the world view
//   <DATA>/fires/t/<ty>_<tx>.json  [[lat, lon, frp (MW), t (minutes since 1970), satellite letter, day 1 / night 0]] of a 10° tile (grid.mjs tileOf)
//   the "fires" part of <DATA>/latest.json: { built, from, to, n, tiles: ['ty_tx', ...] } (no extra request for the page to know)
// Never fails the run (continue-on-error in the workflow).
import fs from 'node:fs/promises';
import path from 'node:path';
import { tileOf } from './grid.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..'), DATA = process.env.GB_DATA || path.join(ROOT, 'data');
const SRC = [['VIIRS_SNPP_NRT', 'N'], ['VIIRS_NOAA20_NRT', '2'], ['VIIRS_NOAA21_NRT', '1']], H = 3600e3, KEEP = 24 * H, EVERY = 55 * 60e3;
const log = m => console.log('fires: ' + m), warn = m => { log(m); if (process.env.GITHUB_ACTIONS) console.log(`::warning title=Fires::${m}`); };

/** one FIRMS CSV (VIIRS) -> rows [lat, lon, frp, t (ms), sat, day]; rows of low confidence or without a time are left out */
export function parseCsv(text, sat) {
  const L = text.trim().split(/\r?\n/); if (L.length < 1) return [];
  const h = L[0].split(','), ix = n => h.indexOf(n), la = ix('latitude'), lo = ix('longitude'), fr = ix('frp'), d = ix('acq_date'), tt = ix('acq_time'),
    cf = ix('confidence'), dn = ix('daynight');
  if (la < 0 || lo < 0 || d < 0 || tt < 0) throw new Error('unexpected header: ' + L[0].slice(0, 120));
  const out = [];
  for (let k = 1; k < L.length; k++) {
    const c = L[k].split(','); if (c.length < h.length) continue;
    const conf = (c[cf] || '').trim().toLowerCase(); if (conf === 'l' || conf === 'low') continue;
    const lat = +c[la], lon = +c[lo], hm = String(c[tt]).padStart(4, '0'), t = Date.parse(`${c[d]}T${hm.slice(0, 2)}:${hm.slice(2)}:00Z`);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(t)) continue;
    out.push([lat, lon, Number.isFinite(+c[fr]) ? +c[fr] : 0, t, sat, c[dn] === 'N' ? 0 : 1]);
  }
  return out;
}

/** rows -> { w, tiles } as written (rows older than KEEP before `now` are dropped) */
export function build(rows, now) {
  const r = rows.filter(x => x[3] > now - KEEP && x[3] <= now + H), cells = new Map(), tiles = new Map();
  for (const [lat, lon, frp, t, sat, day] of r) {
    const ck = Math.floor(lat) + '_' + Math.floor(lon), c = cells.get(ck) || [Math.floor(lat) + 0.5, Math.floor(lon) + 0.5, 0, 0];
    c[2]++; c[3] += frp; cells.set(ck, c);
    const [ty, tx] = tileOf(lat, lon), tk = ty + '_' + tx;
    if (!tiles.has(tk)) tiles.set(tk, []);
    tiles.get(tk).push([Math.round(lat * 1e3) / 1e3, Math.round(lon * 1e3) / 1e3, Math.round(frp * 10) / 10, Math.round(t / 60e3), sat, day]);
  }
  let t0 = Infinity, t1 = -Infinity; for (const x of r) { if (x[3] < t0) t0 = x[3]; if (x[3] > t1) t1 = x[3]; }   // a loop: Math.min(...) overflows beyond ~120 000
  const w = { built: now, from: r.length ? t0 : null, to: r.length ? t1 : null, n: r.length,
    cells: [...cells.values()].map(c => [c[0], c[1], c[2], Math.round(c[3])]) };
  return { w, tiles };
}

async function get(u) {
  for (let k = 0; ; k++) {
    try { const r = await fetch(u, { signal: AbortSignal.timeout(120e3) }); if (!r.ok) throw new Error('HTTP ' + r.status); const t = await r.text();
      if (/^invalid|error/i.test(t.trim().slice(0, 40))) throw new Error(t.trim().slice(0, 80)); return t; }
    catch (e) { if (k >= 2) throw new Error(e.message.replace(/[0-9a-f]{32}/gi, '<key>')); await new Promise(r => setTimeout(r, 10e3 * (k + 1))); }
  }
}

async function main() {
  const key = process.env.FIRMS_MAP_KEY;
  if (!key) { log('no FIRMS_MAP_KEY secret in this repository: skipped (add it in Settings, Secrets and variables, Actions)'); return; }
  const dir = path.join(DATA, 'fires'), lp = path.join(DATA, 'latest.json');
  const old = JSON.parse(await fs.readFile(path.join(dir, 'w.json'), 'utf8').catch(() => 'null'));
  const now = Date.now();
  if (old && now - old.built < EVERY) { log(`read ${Math.round((now - old.built) / 60e3)} min ago: kept`); return; }
  const rows = []; let ok = 0, got = 0;
  for (const [src, sat] of SRC) {
    try { const t = await get(`https://firms.modaps.eosdis.nasa.gov/api/area/csv/${key}/${src}/world/2`), r = parseCsv(t, sat); for (const x of r) rows.push(x); ok++; if (r.length) got++; log(`${src}: ${r.length} detections`); }
    catch (e) { warn(`${src}: ${e.message}`); }
  }
  if (!ok) { warn('no source read: the last fire data are kept'); return; }
  const { w, tiles } = build(rows, now), tmp = path.join(DATA, 'fires.tmp');
  await fs.rm(tmp, { recursive: true, force: true }); await fs.mkdir(path.join(tmp, 't'), { recursive: true });
  await fs.writeFile(path.join(tmp, 'w.json'), JSON.stringify(w));
  for (const [k, v] of tiles) await fs.writeFile(path.join(tmp, 't', k + '.json'), JSON.stringify(v));
  await fs.rm(dir, { recursive: true, force: true }); await fs.rename(tmp, dir);
  const L = JSON.parse(await fs.readFile(lp, 'utf8').catch(() => 'null'));
  if (L) { L.fires = { built: w.built, from: w.from, to: w.to, n: w.n, src: ok, tiles: [...tiles.keys()].sort() }; await fs.writeFile(lp + '.tmp', JSON.stringify(L)); await fs.rename(lp + '.tmp', lp); }
  log(`${w.n} detections of the last 24 h (${ok} of ${SRC.length} satellites read, ${got} with detections), ${w.cells.length} 1° cells, ${tiles.size} tiles`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) main().catch(e => warn(e.message.replace(/[0-9a-f]{32}/gi, '<key>')));
