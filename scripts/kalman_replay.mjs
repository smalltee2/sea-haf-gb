// Station Kalman bias, offline backtest (owner, 15 Dec 2026: "เริ่มเก็บ log สำหรับ Kalman ต่อสถานีเลย"). Nothing on the page uses it.
// The logs it needs are the hourly pair logs of scripts/pairs.mjs (pairs/ on the "history" branch, 35 days): each new station value
// beside the raw GEOS-FP value of the same place and time in each kept run, by lead day. A Kalman filter only looks back, so it can
// be replayed from these logs exactly as a live run would have done it; no second log is written.
//
// Method: the one of SEA-HAF (hotspot-smoke-watch scripts/update.mjs, CFG.kf, kfStep, correct): one filter per station on the
// log-ratio bias b = ln(obs + 1) - ln(model + 1), random walk Q 0.02 per hour, R 0.15, P0 0.5, restarted after 48 h without a value;
// the forecast is (model + 1)·exp(b·exp(-lead / 48 h)) - 1. Constants copied, not fitted here; a fit comes only after the replay.
// Causal: the run of day D is taken as issued at D 00 UTC + ISSUE_H (the run reaches NASA's server at about 10-11 UTC). The filter
// is updated, in time order, with the newest run that was issued before each value; the forecast of run D uses the filter as it was
// at D's issue time, and only values after the issue time are scored (lead day 1 = the hours after issue on the run's own day).
// Scores by lead day and region, raw against corrected: n, bias, RMSE, and hours above 35.4 µg/m³ (> 35.4, the US AQI band the page colours; owner 17 Dec 2026):
// caught (hits), missed, false alarms, POD, false-alarm ratio.
// Run: node scripts/kalman_replay.mjs <folder of pairs-*.csv.gz> [--json out.json]
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { regionName, HIGH } from './score.mjs';
import { dropSuspects, loadPlaces } from './qc.mjs';

export const KF = { Q: 0.02, R: 0.15, P0: 0.5, maxGapH: 48, efoldH: 48 };
export { HIGH }; // one threshold for the whole site: score.mjs (35.4 µg/m³)
export const ISSUE_H = 12, LEADS = 10;
const H = 3600e3, DAY = 864e5;

export function kfStep(st, y, t, par = KF) {
  if (!st || t - st.t > par.maxGapH * H) st = { b: 0, P: par.P0, t: t - H };
  const steps = Math.max(1, Math.round((t - st.t) / H)), P0 = st.P + par.Q * steps, K = P0 / (P0 + par.R);
  return { b: st.b + K * (y - st.b), P: (1 - K) * P0, t };
}
export const correct = (raw, b, leadH, par = KF) => Math.max(0, (raw + 1) * Math.exp(b * Math.exp(-Math.max(0, leadH) / par.efoldH)) - 1);

/** CSV texts of pair logs -> rows {t, loc, lat, lon, obs, b: [10]} (a station and time counted once; the newest file wins) */
export function readRows(texts) {
  const m = new Map();
  for (const txt of texts) for (const line of txt.split('\n').slice(1)) {
    const c = line.split(','); if (c.length < 6) continue;
    const t = Date.parse(c[0]), obs = +c[4]; if (!Number.isFinite(t) || !Number.isFinite(obs) || obs < 0) continue;
    m.set(`${c[1]}|${c[0]}`, { t, loc: c[1], lat: +c[2], lon: +c[3], obs, b: c.slice(5, 5 + LEADS).map(x => x === '' ? null : +x) });
  }
  return [...m.values()];
}

const blank = () => ({ n: 0, so: 0, sr: 0, sk: 0, er: 0, ek: 0, hr: [0, 0, 0], hk: [0, 0, 0] });
function add(s, o, r, k) {
  s.n++; s.so += o; s.sr += r; s.sk += k; s.er += (r - o) ** 2; s.ek += (k - o) ** 2;
  for (const [h, v] of [[s.hr, r], [s.hk, k]]) { if (o > HIGH && v > HIGH) h[0]++; else if (o > HIGH) h[1]++; else if (v > HIGH) h[2]++; }
}
export function summary(s) {
  const f = x => +x.toFixed(2), sk = h => ({ hits: h[0], miss: h[1], fa: h[2], pod: h[0] + h[1] ? f(h[0] / (h[0] + h[1])) : null, far: h[0] + h[2] ? f(h[2] / (h[0] + h[2])) : null });
  return s.n ? { n: s.n, obs: f(s.so / s.n), raw: { bias: f((s.sr - s.so) / s.n), rmse: f(Math.sqrt(s.er / s.n)), ...sk(s.hr) },
    kalman: { bias: f((s.sk - s.so) / s.n), rmse: f(Math.sqrt(s.ek / s.n)), ...sk(s.hk) } } : { n: 0 };
}

/** rows -> { lead: [stats by lead day], region: {name: [stats by lead day]} } */
export function replay(rows, par = KF, issueH = ISSUE_H) {
  const byLoc = new Map();
  for (const r of rows) { let a = byLoc.get(r.loc); if (!a) byLoc.set(r.loc, a = []); a.push(r); }
  const all = Array.from({ length: LEADS }, blank), reg = {};
  for (const list of byLoc.values()) {
    list.sort((a, b) => a.t - b.t);
    const region = regionName(list[0].lat, list[0].lon), R = (reg[region] ||= Array.from({ length: LEADS }, blank));
    // run day (ms of its 00 UTC) for lead day d of a value at time t: the model value stands for t - 30 min (pairs.mjs)
    const runOf = (t, d) => Math.floor((t - 30 * 60e3) / DAY) * DAY - d * DAY;
    // 1. the filter in time order, each value against the newest run issued before it; snapshots at every issue time
    const snaps = new Map(); let st = null;
    const issues = [...new Set(list.flatMap(r => r.b.map((v, d) => v == null ? null : runOf(r.t, d) + issueH * H)).filter(x => x != null))].sort((a, b) => a - b);
    let k = 0;
    for (const r of list) {
      while (k < issues.length && issues[k] < r.t) { snaps.set(issues[k], st); k++; }
      let d0 = -1; for (let d = 0; d < LEADS; d++) if (r.b[d] != null && runOf(r.t, d) + issueH * H < r.t) { d0 = d; break; }
      if (d0 >= 0) st = kfStep(st, Math.log(r.obs + 1) - Math.log(r.b[d0] + 1), r.t, par);
    }
    while (k < issues.length) { snaps.set(issues[k], st); k++; }
    // 2. every forecast made after its issue time, corrected with the filter as it was then
    for (const r of list) for (let d = 0; d < LEADS; d++) {
      const v = r.b[d]; if (v == null) continue;
      const I = runOf(r.t, d) + issueH * H; if (r.t <= I) continue;
      const s = snaps.get(I), b = s && I - s.t <= par.maxGapH * H ? s.b : 0, kv = correct(v, b, (r.t - I) / H, par);
      add(all[d], r.obs, v, kv); add(R[d], r.obs, v, kv);
    }
  }
  return { lead: all.map(summary), region: Object.fromEntries(Object.entries(reg).map(([k, v]) => [k, v.map(summary)])) };
}

async function main() {
  const dir = process.argv[2]; if (!dir) { console.log('usage: node scripts/kalman_replay.mjs <folder of pairs-*.csv.gz> [--json out.json]'); process.exit(1); }
  const files = (await fs.readdir(dir)).filter(f => /^pairs-\d{8}-\d{2}\.csv\.gz$/.test(f)).sort();
  const texts = await Promise.all(files.map(async f => zlib.gunzipSync(await fs.readFile(path.join(dir, f))).toString()));
  // suspect station-days of the station check left out, as in the scores (owner, 20 Dec 2026)
  const D = dropSuspects(texts, await loadPlaces()), rows = readRows(D.texts), out = replay(rows);
  console.log(`kalman replay: ${D.dropped} pairs of ${D.stationDays} suspect station-days and ${D.hours} spike or stuck hours left out (scripts/qc.mjs)`);
  console.log(`kalman replay: ${files.length} files, ${rows.length} station-hours, ${new Set(rows.map(r => r.loc)).size} stations; issue at ${ISSUE_H} UTC, high > ${HIGH}`);
  console.log('lead day      n   bias raw/kf    RMSE raw/kf    caught raw/kf   false-alarm ratio raw/kf');
  out.lead.forEach((s, d) => { if (s.n) console.log(`${String(d + 1).padStart(4)} ${String(s.n).padStart(9)}   ${s.raw.bias} / ${s.kalman.bias}   ${s.raw.rmse} / ${s.kalman.rmse}   ${s.raw.hits} / ${s.kalman.hits} of ${s.raw.hits + s.raw.miss}   ${s.raw.far} / ${s.kalman.far}`); });
  const j = process.argv.indexOf('--json'); if (j > 0) await fs.writeFile(process.argv[j + 1], JSON.stringify(out));
}
if (import.meta.url === `file://${process.argv[1]}`) main();
