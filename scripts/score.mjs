// Scores of the raw GEOS-FP PM2.5 against the OpenAQ stations, by region and lead day, from the pair logs (pairs.mjs) of the
// last 35 days on the "history" branch. Writes <DATA>/score.json (published) and prints a summary.
//
// Hourly pairs: n, stations, mean observed, mean model, bias (model - observed), RMSE, correlation, and the hours above 35.4
// µg/m³ (hits, misses, false alarms, POD, false-alarm ratio, frequency bias; shown in the page's place panel since 15 Dec 2026).
// Daily means (UTC day, a station-day counts when it has at least 18 hourly pairs at that lead): the same, plus the high days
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
import { suspects, placesOf, QC } from './qc.mjs';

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

/** CSV texts of pair logs -> { hourly: {region: [lead stats]}, daily: {...} } (duplicates of loc + time counted once);
 *  skip: Map loc -> Map day -> code of the suspect station-days (qc.mjs), left out */
export function score(texts, leads = 10, skip = null) {
  const seen = new Set(), H = new Map(), D = new Map(), days = new Map(); let skipped = 0;
  const get = (M, reg, d) => { if (!M.has(reg)) M.set(reg, Array.from({ length: leads }, acc)); return M.get(reg)[d]; };
  for (const txt of texts) for (const line of txt.split('\n').slice(1)) {
    if (!line) continue; const c = line.split(','), key = c[1] + '|' + c[0]; if (seen.has(key)) continue; seen.add(key);
    if (skip && skip.get(c[1])?.has(c[0].slice(0, 10))) { skipped++; continue; }
    const lat = +c[2], lon = +c[3], o = +c[4], reg = regionName(lat, lon);
    for (let d = 0; d < leads; d++) { if (c[5 + d] === '' || c[5 + d] == null) continue; const m = +c[5 + d];
      for (const R of [reg, 'World']) { const h = get(H, R, d); add(h, o, m, c[1]); if (o > HIGH && m > HIGH) h.hit++; else if (o > HIGH) h.miss++; else if (m > HIGH) h.fa++; }
      const dk = `${c[1]}|${c[0].slice(0, 10)}|${d}`; let x = days.get(dk); if (!x) days.set(dk, x = { reg, loc: c[1], d, n: 0, o: 0, m: 0 });
      x.n++; x.o += o; x.m += m; }
  }
  for (const x of days.values()) { if (x.n < MIN_HOURS) continue; const o = x.o / x.n, m = x.m / x.n;
    for (const R of [x.reg, 'World']) { const s = get(D, R, x.d); add(s, o, m, x.loc);
      if (o > HIGH && m > HIGH) s.hit++; else if (o > HIGH) s.miss++; else if (m > HIGH) s.fa++; } }
  const obj = (M, daily) => Object.fromEntries([...M].sort((a, b) => (a[0] === 'World' ? -1 : b[0] === 'World' ? 1 : a[0] < b[0] ? -1 : 1)).map(([k, v]) => [k, v.map(s => fin(s, daily))]));
  return { pairs: seen.size - skipped, skipped, hourly: obj(H, true), daily: obj(D, true) };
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
  await fs.writeFile(path.join(DATA, 'qc.json'), JSON.stringify({ built: Date.now(), day: newest || null, rule: QC, ids }));
  const s = score(texts, 10, sus), from = files[0].slice(6, 14), to = files.at(-1).slice(6, 14);
  const out = { built: Date.now(), from, to, model: 'GEOS-FP (raw)', obs: 'OpenAQ latest values, as reported', high: HIGH, minHours: MIN_HOURS,
    qc: { suspectNow: Object.keys(ids).length, stationDays: [...sus.values()].reduce((a, m) => a + m.size, 0) }, ...s };
  await fs.writeFile(path.join(DATA, 'score.json'), JSON.stringify(out));
  const w = s.hourly.World?.[0], wd = s.daily.World?.[0];
  console.log(`score: ${from}-${to}, ${s.pairs} pairs (${s.skipped} of ${out.qc.stationDays} suspect station-days left out; ${out.qc.suspectNow} stations suspect on ${newest}); day 1 hourly n ${w?.n} bias ${w?.bias} RMSE ${w?.rmse} r ${w?.r}` +
    (wd ? `; daily n ${wd.n} high days POD ${wd.pod} FAR ${wd.far}` : ''));
  for (const [reg, v] of Object.entries(s.hourly)) { const x = v[0]; if (x) console.log(`  ${reg}: n ${x.n} (${x.stations} st) obs ${x.obs} model ${x.model} bias ${x.bias} RMSE ${x.rmse} r ${x.r}`); }
}
if (import.meta.url === `file://${process.argv[1]}`) main().catch(e => { console.log(`score: failed: ${e.message}`); if (process.env.GITHUB_ACTIONS) console.log(`::warning title=Score::${e.message}`); });
