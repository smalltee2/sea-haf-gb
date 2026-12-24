// The latest PM2.5 of every OpenAQ location in the world, in 30° × 30° region files, for FAH Global.
// One paged request (OpenAQ v3 /parameters/2/latest, key in the GitHub secret OPENAQ_API_KEY, never in a file). Values are as the
// providers report them, not checked by us beyond a range and an age: the page says so. Some providers report 24-h means
// (e.g. OpenAQ's copies of Thailand's Air4Thai) rather than hourly values.
// Writes <DATA>/st/<ry>_<rx>.json ([[lat, lon, µg/m³, minutes since 1970 UTC, location id], ...]; a sixth element 'h', 'l', 'j', 'z',
// 'p' or 's' (stuck at one high value) marks a station the automatic station check finds suspect, <DATA>/qc.json of scripts/qc.mjs via score.mjs: the page
// still shows it, marked) and the "stations" part of <DATA>/latest.json. A failure keeps the previous files.
// Run: OPENAQ_API_KEY=... node scripts/stations.mjs
import fs from 'node:fs/promises';
import path from 'node:path';

const API = 'https://api.openaq.org/v3', REG = 30, MAX_AGE_H = 3, MAX_V = 1000;
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..'), DATA = process.env.GB_DATA || path.join(ROOT, 'data');
const warn = m => { console.log('OpenAQ: ' + m); if (process.env.GITHUB_ACTIONS) console.log(`::warning title=OpenAQ::${m}`); };

export const regionOf = (lat, lon) => [Math.min(5, Math.max(0, Math.floor((lat + 90) / REG))), Math.min(11, Math.max(0, Math.floor((lon + 180) / REG)))];

/** OpenAQ "latest" results -> Map 'ry_rx' -> rows; keeps one value per location (the newest), within MAX_AGE_H of now;
 *  qc: { location id: code } of the suspect stations, added as a sixth element;
 *  stuck: { location id: value }: 's' as the sixth element while the station still reports that value */
export function toRegions(results, now, qc = {}, stuck = {}) {
  const byLoc = new Map();
  for (const m of results) {
    const t = Date.parse(m?.datetime?.utc || ''), v = m?.value, lat = m?.coordinates?.latitude, lon = m?.coordinates?.longitude, id = m?.locationsId;
    if (!Number.isFinite(t) || !Number.isFinite(v) || !Number.isFinite(lat) || !Number.isFinite(lon) || id == null) continue;
    if (v < 0 || v > MAX_V || now - t > MAX_AGE_H * 3600e3 || t - now > 3600e3 || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
    const old = byLoc.get(id); if (!old || old[3] < t) byLoc.set(id, [lat, lon, v, t, id]);
  }
  const out = new Map();
  for (const [lat, lon, v, t, id] of byLoc.values()) { const k = regionOf(lat, lon).join('_'); if (!out.has(k)) out.set(k, []);
    const row = [+lat.toFixed(4), +lon.toFixed(4), Math.round(v * 10) / 10, Math.round(t / 60e3), id]; if (qc[id]) row.push(qc[id]); else if (stuck[id] === row[2]) row.push('s');
    out.get(k).push(row); }
  return out;
}

async function main() {
  const key = process.env.OPENAQ_API_KEY; if (!key) return warn('no OPENAQ_API_KEY: stations not updated');
  const now = Date.now(), all = [];
  try {
    for (let page = 1; page <= 40; page++) {
      const r = await fetch(`${API}/parameters/2/latest?limit=1000&page=${page}`, { headers: { 'X-API-Key': key, 'User-Agent': 'sea-haf-gb' }, signal: AbortSignal.timeout(60e3) });
      if (!r.ok) throw new Error(`HTTP ${r.status} on page ${page}`);
      const res = (await r.json()).results || []; all.push(...res); if (res.length < 1000) break;
      await new Promise(r => setTimeout(r, 1100));   // the free plan allows 60 requests a minute
    }
  } catch (e) { if (!all.length) return warn(`not read: ${e.message}`); warn(`stopped early (${all.length} results kept): ${e.message}`); }
  // suspects of the station check (scores every 6 h); an old file (over 2 days) is not used
  const Q = JSON.parse(await fs.readFile(path.join(DATA, 'qc.json'), 'utf8').catch(() => 'null')), ok = Q && now - Q.built < 2 * 864e5, qc = ok ? Q.ids || {} : {}, stuck = ok ? Q.stuck || {} : {};
  const regs = toRegions(all, now, qc, stuck), dir = path.join(DATA, 'st');
  await fs.rm(dir, { recursive: true, force: true }); await fs.mkdir(dir, { recursive: true });
  let n = 0; for (const [k, rows] of regs) { await fs.writeFile(path.join(dir, `${k}.json`), JSON.stringify(rows)); n += rows.length; }
  const lp = path.join(DATA, 'latest.json'), L = JSON.parse(await fs.readFile(lp, 'utf8').catch(() => '{}'));
  L.stations = { source: 'OpenAQ (latest value per location, as reported by the provider)', built: now, n, region: REG, maxAgeH: MAX_AGE_H, regions: [...regs.keys()].sort() };
  await fs.writeFile(lp, JSON.stringify(L));
  const mk = [...regs.values()].flat().filter(x => x.length > 5), ns = mk.length, st = mk.filter(x => x[5] === 's');
  console.log(`OpenAQ: ${all.length} results, ${n} locations within ${MAX_AGE_H} h in ${regs.size} regions; ${ns} marked suspect by the station check` + (st.length ? `, ${st.length} of them stuck: ${st.map(x => `${x[4]} at ${x[2]}`).join(', ')}` : ''));
}
if (import.meta.url === `file://${process.argv[1]}`) main().catch(e => warn(`failed: ${e.message}`));
