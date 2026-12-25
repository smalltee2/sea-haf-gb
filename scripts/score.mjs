// Scores of the raw GEOS-FP PM2.5 against the OpenAQ stations, by region and lead day, from the pair logs (pairs.mjs) of the
// last 35 days on the "history" branch. Writes <DATA>/score.json (published) and prints a summary.
//
// Hourly pairs: n, stations, mean observed, mean model, bias (model - observed), RMSE, correlation, and the hours above 35.4
// µg/m³ (hits, misses, false alarms, POD, false-alarm ratio, frequency bias; shown in the page's place panel since 15 Dec 2026).
// Lead day (owner's test, 19 Dec 2026): hours after the run was available, as the page's user meets it: day 1 = hours 1-24 after
// the run came out, day 2 = 25-48, ... A run is available at the end of the hour of the first pair log that holds a value of it
// (the hourly job builds the run and logs the pairs together; GEOS-FP's 00 UTC run is built about 13 UTC). Hours before that are
// not scored (no forecast was out). Until 19 Dec 2026 the lead day was the UTC calendar day from the run's 00 UTC, so day 1 held
// only the hours after about 13 UTC and its daily score almost never had 18 hours (63 station-days against 35,172 on day 2).
// The pair logs keep their calendar columns b0-b9; the run of column d at time t is the UTC day of t - 30 min minus d days.
// Daily means (a 24-h lead window of a run, a station-day counts when it has at least 18 hourly pairs in it): the same, plus the high days
// (24-h mean > 35.4 µg/m³, the start of the US AQI band "unhealthy for sensitive groups", the band the page colours):
// hits, misses, false alarms, POD, false-alarm ratio and frequency bias.
// Station values are taken as reported: low-cost sensors and reference monitors are mixed, as on the page. Station-days that the
// automatic station check (scripts/qc.mjs: the station against its neighbours, never against the model) finds suspect are left
// out (owner's test, 19 Dec 2026); the suspects of the newest day go to <DATA>/qc.json (not published), which stations.mjs
// marks on the page.
// Run: node scripts/score.mjs <folder of pairs-*.csv.gz>
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { suspects, badHours, stuckNow, placesOf, QC } from './qc.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..'), DATA = process.env.GB_DATA || path.join(ROOT, 'data');
export const HIGH = 35.4, MIN_HOURS = 18;

// coarse boxes, first match wins (borders are approximate)
export const REGIONS = [
  ['Europe', (a, o) => a >= 35 && a <= 72 && o >= -25 && o < 40],
  ['Middle East', (a, o) => a >= 12 && a < 42 && o >= 34 && o < 63],
  ['Africa', (a, o) => a >= -36 && a < 38 && o >= -20 && o < 52],
  ['South Asia', (a, o) => a >= 5 && a < 37 && o >= 60 && o < 92],
  ['Southeast Asia', (a, o) => a >= -11 && a < 28 && o >= 92 && o < 141],
  ['East Asia', (a, o) => a >= 18 && a < 55 && o >= 100 && o < 150],
  ['North & Central Asia', (a, o) => a >= 35 && o >= 40],
  ['North America', (a, o) => a >= 15 && o >= -170 && o < -50],
  ['South & Central America', (a, o) => a < 15 && o >= -120 && o < -30],
  ['Oceania', (a, o) => a < 0 && o >= 110],
];
export const regionName = (a, o) => (REGIONS.find(([, f]) => f(a, o)) || ['Other'])[0];

const acc = () => ({ n: 0, so: 0, sm: 0, soo: 0, smm: 0, som: 0, st: new Set(), hit: 0, miss: 0, fa: 0 });
const add = (s, o, m, loc) => { s.n++; s.so += o; s.sm += m; s.soo += o * o; s.smm += m * m; s.som += o * m; if (loc != null) s.st.add(loc); };
function fin(s, daily) {
  if (!s.n) return null;
  const mo = s.so / s.n, mm = s.sm / s.n, vo = s.soo / s.n - mo * mo, vm = s.smm / s.n - mm * mm, cov = s.som / s.n - mo * mm;
  const r = vo > 0 && vm > 0 ? cov / Math.sqrt(vo * vm) : null, f = x => (x == null ? null : Math.round(x * 100) / 100);
  const out = { n: s.n, stations: s.st.size, obs: f(mo), model: f(mm), bias: f(mm - mo), rmse: f(Math.sqrt(Math.max(0, (s.soo - 2 * s.som + s.smm) / s.n))), r: f(r) };
  if (daily) Object.assign(out, { hit: s.hit, miss: s.miss, fa: s.fa, pod: f(s.hit + s.miss ? s.hit / (s.hit + s.miss) : null),
    far: f(s.hit + s.fa ? s.fa / (s.hit + s.fa) : null), fbias: f(s.hit + s.miss ? (s.hit + s.fa) / (s.hit + s.miss) : null) });
  return out;
}

const DAY = 864e5, HOUR = 3600e3;
const runOf = (t, d) => Math.floor((Date.parse(t) - 30 * 60e3) / DAY) * DAY - d * DAY;   // 00 UTC of the run of column d (ms)

/** pair-log file names (pairs-YYYYMMDD-HH...) and texts -> Map run 00 UTC (ms) -> availability (ms): the end of the hour of the
 *  first log with a value of the run. A run first seen in the first log was out before it: the median delay of the others. */
export function availability(files, texts) {
  const first = new Map(), stamp = f => Date.UTC(+f.slice(6, 10), +f.slice(10, 12) - 1, +f.slice(12, 14), +f.slice(15, 17)) + HOUR;
  const order = files.map((f, k) => [stamp(f), k]).sort((a, b) => a[0] - b[0]);
  for (const [s, k] of order) for (const line of texts[k].split('\n').slice(1)) {
    if (!line) continue; const c = line.split(',');
    for (let d = 0; d < 10; d++) if (c[5 + d] !== '' && c[5 + d] != null) { const r = runOf(c[0], d); if (!first.has(r)) first.set(r, s); }
  }
  const s0 = order.length ? order[0][0] : 0, lag = [...first].filter(([, s]) => s !== s0).map(([r, s]) => s - r).sort((a, b) => a - b);
  const med = lag.length ? lag[Math.floor((lag.length - 1) / 2)] : 14 * HOUR;
  return new Map([...first].map(([r, s]) => [r, s === s0 ? r + med : s]));
}

/** CSV texts of pair logs -> { hourly: {region: [lead stats]}, daily: {...} } (duplicates of loc + time counted once).
 *  avail (availability()): lead day by hours after the run was available; without it the UTC calendar day of the run (before 19 Dec 2026).
 *  skip: Map loc -> Map day -> code of the suspect station-days (qc.mjs), left out;
 *  hrs: Set 'loc|t' of the spike and stuck hours (qc.mjs), left out */
export function score(texts, leads = 10, avail = null, skip = null, hrs = null) {
  const seen = new Set(), H = new Map(), D = new Map(), days = new Map(); let skipped = 0;
  const get = (M, reg, d) => { if (!M.has(reg)) M.set(reg, Array.from({ length: leads }, acc)); return M.get(reg)[d]; };
  for (const txt of texts) for (const line of txt.split('\n').slice(1)) {
    if (!line) continue; const c = line.split(','), key = c[1] + '|' + c[0]; if (seen.has(key)) continue; seen.add(key);
    if ((skip && skip.get(c[1])?.has(c[0].slice(0, 10))) || hrs?.has(key)) { skipped++; continue; }
    const lat = +c[2], lon = +c[3], o = +c[4], reg = regionName(lat, lon);
    for (let col = 0; col < 10; col++) { if (c[5 + col] === '' || c[5 + col] == null) continue; const m = +c[5 + col];
      let d = col, dk = `${c[1]}|${c[0].slice(0, 10)}|${col}`;
      if (avail) { const r = runOf(c[0], col), A = avail.get(r); if (A == null) continue;
        const h = (Date.parse(c[0]) - A) / HOUR; if (h <= 0) continue; d = Math.ceil(h / 24) - 1; dk = `${c[1]}|${r}|${d}`; }
      if (d >= leads) continue;
      for (const R of [reg, 'World']) { const h = get(H, R, d); add(h, o, m, c[1]); if (o > HIGH && m > HIGH) h.hit++; else if (o > HIGH) h.miss++; else if (m > HIGH) h.fa++; }
      let x = days.get(dk); if (!x) days.set(dk, x = { reg, loc: c[1], d, n: 0, o: 0, m: 0 });
      x.n++; x.o += o; x.m += m; }
  }
  for (const x of days.values()) { if (x.n < MIN_HOURS) continue; const o = x.o / x.n, m = x.m / x.n;
    for (const R of [x.reg, 'World']) { const s = get(D, R, x.d); add(s, o, m, x.loc);
      if (o > HIGH && m > HIGH) s.hit++; else if (o > HIGH) s.miss++; else if (m > HIGH) s.fa++; } }
  const obj = (M, daily) => Object.fromEntries([...M].sort((a, b) => (a[0] === 'World' ? -1 : b[0] === 'World' ? 1 : a[0] < b[0] ? -1 : 1)).map(([k, v]) => [k, v.map(s => fin(s, daily))]));
  return { pairs: seen.size - skipped, skipped, hourly: obj(H, true), daily: obj(D, true) };
}

// Stations dropping out (logging only, 25 Dec 2026): about 500 of 580 Indian stations stopped arriving for 30 h (23 Dec 11 UTC to
// 24 Dec 17 UTC) and no run said so, while the scores of South Asia and of the world moved with it. Per 10° box: the stations
// reporting in the 6 h that ended 3 h before the newest log (older values are never logged: stations.mjs keeps 3 h) against the
// median of the same 6 h on the 3 days before; a box counts when that usual number is at least 20 and it has fewer than half.
// The same hours of the day are compared because some networks pause every day at the same hours (New South Wales, 12 of 38 at
// 13-18 UTC). Logs of 14-25 Dec 2026, 31 scorings x about 60 such boxes: no box below 0.7 except in four real gaps of 1-2 days
// (India 23-24 Dec, 0-41 %; Mexico from 24 Dec, 12-20 %; Colombia 20-21 Dec, 9-14 %; northern Japan 19-21 Dec, 45 %);
// by region the lowest ratio outside the Indian gap was 0.80. After 2 days out the lower number is the usual one and the warning ends.
export const DROP = { box: 10, winH: 6, lagH: 3, days: 3, minUsual: 20, ratio: 0.5 };
/** pair-log texts, end (ms: the end of the hour of the newest log) -> [{ lat, lon, region, now, usual }] of the 10° boxes
 *  (south-west corner) far below their usual number of reporting stations, the largest first; [] when the logs do not reach back the 3 days */
export function dropouts(texts, end, cfg = DROP) {
  const t1 = end - cfg.lagH * HOUR, iso = t => new Date(t).toISOString().slice(0, 16) + 'Z', from = iso(t1 - (cfg.days * 24 + cfg.winH) * HOUR);
  const M = new Map(); let first = null;
  for (const txt of texts) for (const line of txt.split('\n').slice(1)) {
    if (!line) continue; const c = line.split(',', 4); if (first == null || c[0] < first) first = c[0]; if (c[0] <= from) continue;
    const age = (t1 - Date.parse(c[0])) / HOUR, k = Math.floor(age / 24); if (age < 0 || k > cfg.days || age - k * 24 >= cfg.winH) continue;
    const key = Math.floor(+c[2] / cfg.box) * cfg.box + ',' + Math.floor(+c[3] / cfg.box) * cfg.box;
    let b = M.get(key); if (!b) M.set(key, b = Array.from({ length: cfg.days + 1 }, () => new Set())); b[k].add(c[1]);
  }
  if (first == null || first > from) return [];
  const out = [];
  for (const [key, b] of M) { const ref = b.slice(1).map(s => s.size).sort((x, y) => x - y), usual = ref[Math.floor((ref.length - 1) / 2)], now = b[0].size;
    if (usual >= cfg.minUsual && now < cfg.ratio * usual) { const [lat, lon] = key.split(',').map(Number); out.push({ lat, lon, region: regionName(lat + cfg.box / 2, lon + cfg.box / 2), now, usual }); } }
  return out.sort((x, y) => y.usual - x.usual);
}

async function main() {
  const dir = process.argv[2]; if (!dir) throw new Error('usage: node scripts/score.mjs <folder of pairs-*.csv.gz>');
  const files = (await fs.readdir(dir).catch(() => [])).filter(f => /^pairs-\d{8}-\d{2}\.csv\.gz$/.test(f)).sort();
  if (!files.length) return console.log('score: no pair logs yet');
  const texts = []; for (const f of files) texts.push(zlib.gunzipSync(await fs.readFile(path.join(dir, f))).toString());
  // the first logs (13 Dec 2026, header d0..) took the 0.5° map cell; once logs of the native bilinear value (header b0..) exist,
  // only those are scored, so the scores are of one method
  if (texts.some(t => t.startsWith('t,loc,lat,lon,obs,b0'))) for (let k = texts.length - 1; k >= 0; k--) if (!texts[k].startsWith('t,loc,lat,lon,obs,b0')) { texts.splice(k, 1); files.splice(k, 1); }
  const places = placesOf(await fs.readFile(path.join(ROOT, 'geo', 'places.tsv'), 'utf8').catch(() => ''));
  const sus = suspects(texts, places), newest = [...sus.values()].flatMap(m => [...m.keys()]).sort().at(-1), ids = {};
  for (const [loc, m] of sus) if (newest && m.has(newest)) ids[loc] = m.get(newest);
  const hrs = badHours(texts, sus), stuck = stuckNow(texts, hrs.stuck);
  await fs.writeFile(path.join(DATA, 'qc.json'), JSON.stringify({ built: Date.now(), day: newest || null, rule: QC, ids, stuck }));
  const avail = availability(files, texts), s = score(texts, 10, avail, sus, hrs.all), from = files[0].slice(6, 14), to = files.at(-1).slice(6, 14);
  const out = { built: Date.now(), from, to, model: 'GEOS-FP (raw)', obs: 'OpenAQ latest values, as reported', high: HIGH, minHours: MIN_HOURS,
    lead: 'avail', leadNote: 'lead day = hours after the run was available: day 1 = 1-24 h, day 2 = 25-48 h, ...',
    avail: Object.fromEntries([...avail].sort((a, b) => a[0] - b[0]).map(([r, a]) => [new Date(r).toISOString().slice(0, 10).replace(/-/g, ''), a])),
    qc: { suspectNow: Object.keys(ids).length, stationDays: [...sus.values()].reduce((a, m) => a + m.size, 0), spikeHours: hrs.spike.size, stuckHours: hrs.stuck.size }, ...s };
  await fs.writeFile(path.join(DATA, 'score.json'), JSON.stringify(out));
  const w = s.hourly.World?.[0], wd = s.daily.World?.[0];
  console.log(`score: ${from}-${to}, ${s.pairs} pairs (${s.skipped} pairs of ${out.qc.stationDays} suspect station-days and ${hrs.spike.size} spike and ${hrs.stuck.size} stuck hours left out; ${out.qc.suspectNow} stations suspect on ${newest}); day 1 hourly n ${w?.n} bias ${w?.bias} RMSE ${w?.rmse} r ${w?.r}` +
    (wd ? `; daily n ${wd.n} high days POD ${wd.pod} FAR ${wd.far}` : ''));
  { const by = {}; for (const m of sus.values()) for (const c of m.values()) by[c] = (by[c] || 0) + 1;   // station-days by rule (qc.mjs)
    const J = [...sus].flatMap(([loc, m]) => [...m].filter(([, c]) => c === 'j').map(([d]) => `${loc} ${d.slice(5)}`));
    console.log(`  station check: suspect station-days by rule ${['h', 'l', 'j', 'z', 'p'].map(c => `${c} ${by[c] || 0}`).join(', ')}` + (J.length ? `; one-day jumps (j): ${J.slice(0, 30).join(', ')}${J.length > 30 ? ', ...' : ''}` : ''));
    const at = k => { const n = {}; for (const x of hrs[k]) { const l = x.split('|')[0]; n[l] = (n[l] || 0) + 1; } return Object.entries(n).map(([l, c]) => `${l} (${c})`).slice(0, 30).join(', ') || 'none'; };
    console.log(`  hours left out by station: spike ${at('spike')}; stuck ${at('stuck')}; still stuck (marked on the page): ${Object.entries(stuck).map(([l, v]) => `${l} at ${v}`).join(', ') || 'none'}`); }
  for (const [reg, v] of Object.entries(s.hourly)) { const x = v[0]; if (x) console.log(`  ${reg}: n ${x.n} (${x.stations} st) obs ${x.obs} model ${x.model} bias ${x.bias} RMSE ${x.rmse} r ${x.r}`); }
  { const last = files.at(-1), end = Date.UTC(+last.slice(6, 10), +last.slice(10, 12) - 1, +last.slice(12, 14), +last.slice(15, 17)) + HOUR, drop = dropouts(texts, end);
    const at = d => `${Math.abs(d.lat)}°${d.lat < 0 ? 'S' : 'N'} ${Math.abs(d.lon)}°${d.lon < 0 ? 'W' : 'E'} (${d.region}) ${d.now} of ${d.usual}`;
    const m = `stations reporting in the ${DROP.winH} h to ${new Date(end - DROP.lagH * HOUR).toISOString().slice(0, 13)} UTC, far below the usual number of the same hours in ${drop.length} 10° box${drop.length === 1 ? '' : 'es'} (south-west corner): ${drop.slice(0, 8).map(at).join('; ')}${drop.length > 8 ? '; ...' : ''}`;
    if (!drop.length) console.log(`  stations by 10° box: none below half its usual number of the same ${DROP.winH} h on the ${DROP.days} days before`);
    else { console.log('  ' + m); if (process.env.GITHUB_ACTIONS) console.log(`::warning title=Stations::${m}`); } }
}
if (import.meta.url === `file://${process.argv[1]}`) main().catch(e => { console.log(`score: failed: ${e.message}`); if (process.env.GITHUB_ACTIONS) console.log(`::warning title=Score::${e.message}`); });
