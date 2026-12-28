// Multi-level expert ensemble, silent test (owner, 16 Dec 2026: "เริ่มเก็บ expert ML หลายระดับ แบบเงียบเลย"). Nothing on the page
// or in the forecast uses it (CLAUDE.md rule 6): it is scored, and the owner decides after the test.
//
// It needs no log of its own: like scripts/kalman_replay.mjs it is replayed causally from the hourly pair logs (pairs/ on the
// branch "history", 35 days), so every run of it reproduces what a live run would have done. Its day sums go to experts/ on the
// same branch (kept beyond the 35 days of the pair logs), so the record grows while the pair logs roll over.
//
// Target: the log error of the raw model, r = ln(obs + 1) - ln(GEOS-FP + 1), as in SEA-HAF's ml.mjs (there after its own chain).
// Experts: each predicts r̂ for a forecast from values measured before the run's issue time; levels from the station up to the
// world, so a station without history still gets the bias of its area:
//   base     r̂ = 0 (the raw model)
//   kalman   the station Kalman bias of kalman_replay.mjs (SEA-HAF's constants), faded with the lead
//   station  mean r of the station, last 7 days
//   stHour   the same by local solar time (3-h bins), last 7 days, shrunk toward the station's mean
//   cell     mean r of all stations in the 1° square, last 3 days
//   box      the same in the 5° square, last 3 days
//   region   the same in the region of scripts/score.mjs, last 7 days
//   world    all stations, last 7 days
// Each mean is shrunk toward 0 (toward the station for stHour) by n/(n + 20) (SEA-HAF's shrinkK). The residuals are taken against
// the newest run issued before each value (as the Kalman filter).
// Combination: SEA-HAF's exponentially weighted forecaster with fixed share (Littlestone & Warmuth 1994; Herbster & Warmuth 1998;
// eta 2, share 0.05), with one set of weights per region and lead day: at each issue time the weights are updated with the mean
// squared log error of each expert over the forecasts verified in the 24 h before (all made by earlier runs: out of sample).
// The combined correction is limited to ±ln 2, as in SEA-HAF. The constants start as SEA-HAF's; once the logs are long enough,
// scripts/fit_experts.mjs fits them on the earlier days and keeps them only where the later days are better (owner, 16 Dec 2026:
// start with SEA-HAF's, then adjust to the real data); --cfg <its file> then uses them.
// Causal: run D is issued at D 00 UTC + ISSUE_H; it uses only values before that time and only later values are scored.
//
// Scores (µg/m³) by lead day and region, for the raw model, each expert and the ensemble: n, bias, RMSE, and hours above 35.4
// (the site's high hour, HIGH of score.mjs, as kalman_replay.mjs): caught, missed, false alarms, POD, false-alarm ratio.
// Run: node scripts/experts.mjs <folder of pairs-*.csv.gz> [--json out.json] [--days <folder for the day sums>] [--cfg <fit file>]
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { REGIONS, regionName } from './score.mjs';
import { KF, ISSUE_H, HIGH, LEADS, kfStep } from './kalman_replay.mjs';
import { dropSuspects, loadPlaces } from './qc.mjs';

export const EX = { windows: { station: 7, stHour: 7, cell: 3, box: 3, region: 7, world: 7 }, shrinkK: 20, eta: 2, share: 0.05, clip: Math.LN2,
  minUpdate: 30, warmDays: 7, kf: { ...KF } };
export const EXPERTS = ['base', 'kalman', 'station', 'stHour', 'cell', 'box', 'region', 'world'];
export const METHODS = ['raw', ...EXPERTS.slice(1), 'ens'];
const H = 3600e3, DAY = 864e5, NE = EXPERTS.length;
export const REG = [...REGIONS.map(r => r[0]), 'Other'];
const NR = REG.length;
const runOf = (t, d) => Math.floor((t - 30 * 60e3) / DAY) * DAY - d * DAY;

/** pair-log CSV texts -> compact columns, sorted by time; a station and time counted once (the newest file wins) */
export function readPairs(texts) {
  const m = new Map();
  for (const txt of texts) for (const line of txt.split('\n').slice(1)) {
    const c = line.split(','); if (c.length < 6) continue;
    const t = Date.parse(c[0]), obs = +c[4]; if (!Number.isFinite(t) || !Number.isFinite(obs) || obs < 0 || c[4] === '') continue;
    m.set(c[1] + '|' + c[0], c);
  }
  const rows = [...m.values()].map(c => [Date.parse(c[0]), c]).sort((a, b) => a[0] - b[0]), n = rows.length;
  const T = new Float64Array(n), O = new Float32Array(n), S = new Int32Array(n), B = new Float32Array(n * LEADS).fill(NaN), ids = new Map(), st = [];
  rows.forEach(([t, c], i) => {
    let s = ids.get(c[1]); if (s == null) { s = st.length; ids.set(c[1], s); const lat = +c[2], lon = +c[3]; st.push({ id: c[1], lat, lon, reg: REG.indexOf(regionName(lat, lon)), cell: Math.floor(lat) * 1000 + Math.floor(lon), box: Math.floor(lat / 5) * 1000 + Math.floor(lon / 5) }); }
    T[i] = t; O[i] = +c[4]; S[i] = s; for (let d = 0; d < LEADS; d++) { const v = c[5 + d]; if (v !== '' && v != null && Number.isFinite(+v)) B[i * LEADS + d] = +v; }
  });
  return { n, T, O, S, B, st };
}

/** EX with the constants of a fit that passed its test (fit_experts.mjs), else EX */
export function withFit(fit) {
  if (!fit || !fit.pass || !fit.cfg) return EX;
  const c = fit.cfg; return { ...EX, shrinkK: c.shrinkK ?? EX.shrinkK, eta: c.eta ?? EX.eta, share: c.share ?? EX.share, clip: c.clip ?? EX.clip, kf: { ...EX.kf, ...(c.kf || {}) } };
}
/** the day sums of replay() between two days (ms of 00 UTC, to exclusive) and lead days [d0, d1) -> summary of each method */
export function sumDays(days, from, to, d0 = 0, d1 = 5) {
  const S = Object.fromEntries(METHODS.map(m => [m, blank()]));
  for (const [day, v] of days) if (day >= from && day < to) for (const m of METHODS) for (let d = d0; d < d1; d++) {
    const a = v[m][d], s = S[m]; s.n += a.n; s.so += a.so; s.sm += a.sm; s.se += a.se; for (let k = 0; k < 3; k++) s.h[k] += a.h[k]; }
  return Object.fromEntries(METHODS.map(m => [m, summary(S[m])]));
}
const blank = () => ({ n: 0, so: 0, sm: 0, se: 0, h: [0, 0, 0] });
function add(s, o, m) { s.n++; s.so += o; s.sm += m; s.se += (m - o) ** 2; if (o > HIGH && m > HIGH) s.h[0]++; else if (o > HIGH) s.h[1]++; else if (m > HIGH) s.h[2]++; }
export function summary(s) {
  const f = x => +x.toFixed(2), [a, b, c] = s.h;
  return s.n ? { n: s.n, obs: f(s.so / s.n), bias: f((s.sm - s.so) / s.n), rmse: f(Math.sqrt(s.se / s.n)), hits: a, miss: b, fa: c,
    pod: a + b ? f(a / (a + b)) : null, far: a + c ? f(c / (a + c)) : null } : { n: 0 };
}
const solarBin = (t, lon) => Math.floor(((((t - 30 * 60e3) / H + lon / 15) % 24) + 24) % 24 / 3);

/** the replay: P from readPairs -> { lead, region, weights, days }. onScore(day ms, region index, lead, obs, values in the order of METHODS): each scored forecast (bias_test.mjs) */
export function replay(P, par = EX, issueH = ISSUE_H, onScore = null) {
  const { n, T, O, S, B, st } = P; if (!n) return null;
  // the residual of each value against the newest run issued before it (index of the row, r); -1 lead when none
  const R = new Float32Array(n).fill(NaN);
  for (let i = 0; i < n; i++) for (let d = 0; d < LEADS; d++) { const v = B[i * LEADS + d]; if (v === v && runOf(T[i], d) + issueH * H < T[i]) { R[i] = Math.log(O[i] + 1) - Math.log(v + 1); break; } }
  const firstRun = runOf(T[0], 0) - (LEADS - 1) * DAY, lastRun = runOf(T[n - 1], 0);
  const issues = []; for (let D = firstRun; D <= lastRun; D += DAY) issues.push(D + issueH * H);
  const W = Array.from({ length: NR * LEADS }, () => new Float64Array(NE).fill(1 / NE));
  const loss = new Map();   // issue index -> { s: Float64Array(NR*LEADS*NE), c: Float64Array(NR*LEADS) }
  const stats = Object.fromEntries(METHODS.map(m => [m, { lead: Array.from({ length: LEADS }, blank), reg: Array.from({ length: NR * LEADS }, blank) }]));
  const days = new Map();   // UTC day of the value -> { method: [blank by lead] }
  const kst = new Array(st.length).fill(null); let kp = 0;
  const shr = (s, c, k = par.shrinkK, to = 0) => (c ? to + (s / c - to) * c / (c + k) : to);
  const firstT = T[0];
  for (let k = 0; k < issues.length; k++) {
    const I = issues[k], D = I - issueH * H;
    // 1. weights: the forecasts verified in the 24 h before this issue (made by earlier runs)
    const L = loss.get(k); if (L) for (let g = 0; g < NR * LEADS; g++) {
      if (L.c[g] < par.minUpdate) continue; const w = W[g]; let s = 0;
      for (let e = 0; e < NE; e++) { w[e] *= Math.exp(-par.eta * L.s[g * NE + e] / L.c[g]); s += w[e]; }
      for (let e = 0; e < NE; e++) w[e] = (1 - par.share) * w[e] / s + par.share / NE;
    }
    loss.delete(k);
    // 2. the Kalman filters up to the issue time, in time order
    for (; kp < n && T[kp] < I; kp++) if (R[kp] === R[kp]) kst[S[kp]] = kfStep(kst[S[kp]], R[kp], T[kp], par.kf);
    // 3. the means of each level over its window before the issue time
    const acc = { station: new Map(), stHour: new Map(), cell: new Map(), box: new Map(), region: new Map(), world: new Map() };
    const t0 = I - Math.max(...Object.values(par.windows)) * DAY;
    let lo = 0, hi = n; while (lo < hi) { const m = (lo + hi) >> 1; if (T[m] < t0) lo = m + 1; else hi = m; }
    for (let i = lo; i < n && T[i] < I; i++) {
      const r = R[i]; if (r !== r) continue; const s = st[S[i]], age = (I - T[i]) / DAY;
      const put = (lvl, key) => { if (age > par.windows[lvl]) return; const a = acc[lvl].get(key); if (a) { a[0] += r; a[1]++; } else acc[lvl].set(key, [r, 1]); };
      put('station', S[i]); put('stHour', S[i] * 8 + solarBin(T[i], s.lon)); put('cell', s.cell); put('box', s.box); put('region', s.reg); put('world', 0);
    }
    const mean = (lvl, key, to = 0) => { const a = acc[lvl].get(key); return a ? shr(a[0], a[1], par.shrinkK, to) : to; };
    // 4. the forecasts of run D (its values after the issue time), each expert, the ensemble, the scores
    let a = 0, b = n; while (a < b) { const m = (a + b) >> 1; if (T[m] <= I) a = m + 1; else b = m; }
    for (let i = a; i < n; i++) {
      const t = T[i], d = Math.floor((t - 30 * 60e3) / DAY) - D / DAY; if (d >= LEADS) break; if (d < 0) continue;
      const v = B[i * LEADS + d]; if (v !== v) continue;
      const si = S[i], s = st[si], ks = kst[si], kb = ks && I - ks.t <= par.kf.maxGapH * H ? ks.b : 0, stn = mean('station', si);
      const rh = [0, kb * Math.exp(-(t - I) / H / par.kf.efoldH), stn, mean('stHour', si * 8 + solarBin(t, s.lon), stn), mean('cell', s.cell), mean('box', s.box), mean('region', s.reg), mean('world', 0)];
      const g = s.reg * LEADS + d, w = W[g]; let re = 0; for (let e = 0; e < NE; e++) re += w[e] * rh[e];
      re = Math.max(-par.clip, Math.min(par.clip, re));
      const y = Math.log(O[i] + 1) - Math.log(v + 1), o = O[i], fc = x => Math.max(0, (v + 1) * Math.exp(x) - 1);
      // the loss goes to the first issue after the value
      const kk = Math.floor((t - issues[0]) / DAY) + 1; let Lk = loss.get(kk); if (!Lk) loss.set(kk, Lk = { s: new Float64Array(NR * LEADS * NE), c: new Float64Array(NR * LEADS) });
      Lk.c[g]++; for (let e = 0; e < NE; e++) Lk.s[g * NE + e] += (y - rh[e]) ** 2;
      if (t - firstT < par.warmDays * DAY) continue;   // the first week only trains: the windows and weights start empty
      const vals = [v, ...rh.slice(1).map(fc), fc(re)], day = Math.floor((t - 30 * 60e3) / DAY) * DAY;
      let dd = days.get(day); if (!dd) days.set(day, dd = Object.fromEntries(METHODS.map(m => [m, Array.from({ length: LEADS }, blank)])));
      if (onScore) onScore(day, s.reg, d, o, vals);
      METHODS.forEach((m, j) => { add(stats[m].lead[d], o, vals[j]); add(stats[m].reg[g], o, vals[j]); add(dd[m][d], o, vals[j]); });
    }
  }
  const region = {};
  REG.forEach((r, ri) => { if (!stats.raw.reg.slice(ri * LEADS, ri * LEADS + LEADS).some(s => s.n)) return;
    region[r] = Object.fromEntries(METHODS.map(m => [m, stats[m].reg.slice(ri * LEADS, ri * LEADS + LEADS).map(summary)])); });
  const weights = {};
  REG.forEach((r, ri) => { if (region[r]) weights[r] = W.slice(ri * LEADS, ri * LEADS + LEADS).map(w => Object.fromEntries(EXPERTS.map((e, j) => [e, +w[j].toFixed(3)]))); });
  return { lead: Object.fromEntries(METHODS.map(m => [m, stats[m].lead.map(summary)])), region, weights, days, scoredFrom: firstT + par.warmDays * DAY };
}

async function main() {
  const dir = process.argv[2]; if (!dir) { console.log('usage: node scripts/experts.mjs <folder of pairs-*.csv.gz> [--json out.json] [--days <folder>]'); process.exit(1); }
  const files = (await fs.readdir(dir)).filter(f => /^pairs-\d{8}-\d{2}\.csv\.gz$/.test(f)).sort();
  const texts = await Promise.all(files.map(async f => zlib.gunzipSync(await fs.readFile(path.join(dir, f))).toString()));
  // suspect station-days of the station check left out, as in the scores (owner, 20 Dec 2026)
  const D = dropSuspects(texts, await loadPlaces()), P = readPairs(D.texts); texts.length = 0; D.texts.length = 0;
  console.log(`experts: ${D.dropped} pairs of ${D.stationDays} suspect station-days and ${D.hours} spike or stuck hours left out (scripts/qc.mjs)`);
  const arg = k => { const j = process.argv.indexOf(k); return j > 0 ? process.argv[j + 1] : null; };
  // constants: SEA-HAF's, or those of scripts/fit_experts.mjs where its held-out test passed (owner, 16 Dec 2026)
  const fit = arg('--cfg') ? JSON.parse(await fs.readFile(arg('--cfg'), 'utf8').catch(() => 'null')) : null, par = withFit(fit);
  console.log(`experts: constants ${fit && fit.pass ? 'fitted ' + new Date(fit.built).toISOString().slice(0, 10) + ' (' + fit.note + ')' : "SEA-HAF's (no passing fit yet)"}`);
  const out = replay(P, par);
  if (!out) { console.log('experts: no pairs'); return; }
  console.log(`experts (silent test): ${files.length} files, ${P.n} station-hours, ${P.st.length} stations; scored from ${new Date(out.scoredFrom).toISOString().slice(0, 10)} (the first ${EX.warmDays} days only train); high > ${HIGH}`);
  console.log('lead day        n   RMSE raw / kalman / ens    caught raw / kalman / ens of high    false-alarm ratio raw / kalman / ens');
  for (let d = 0; d < LEADS; d++) { const [r, k, e] = ['raw', 'kalman', 'ens'].map(m => out.lead[m][d]); if (!r.n) continue;
    console.log(`${String(d + 1).padStart(4)} ${String(r.n).padStart(10)}   ${r.rmse} / ${k.rmse} / ${e.rmse}   ${r.hits} / ${k.hits} / ${e.hits} of ${r.hits + r.miss}   ${r.far} / ${k.far} / ${e.far}`); }
  const j = arg('--json'); if (j) await fs.writeFile(j, JSON.stringify({ built: Date.now(), files: files.length, rows: P.n, stations: P.st.length, issueH: ISSUE_H, high: HIGH, cfg: par, fitted: !!(fit && fit.pass), experts: EXPERTS, ...out, days: undefined }));
  // day sums of the complete UTC days (not today), each written once: the record that outlives the 35 days of pair logs
  const dd = arg('--days'); if (dd) {
    await fs.mkdir(dd, { recursive: true }); const today = Math.floor(Date.now() / DAY) * DAY; let w = 0;
    for (const [day, v] of out.days) { if (day >= today) continue;
      const f = path.join(dd, `ex-${new Date(day).toISOString().slice(0, 10).replace(/-/g, '')}.json`);
      if (await fs.access(f).then(() => true, () => false)) continue;
      await fs.writeFile(f, JSON.stringify({ day: new Date(day).toISOString().slice(0, 10), high: HIGH, sums: v })); w++; }
    console.log(`experts: ${w} new day sums in ${dd}`);
  }
}
if (import.meta.url === `file://${process.argv[1]}`) main().catch(e => { console.log('experts: ' + e.message); if (process.env.GITHUB_ACTIONS) console.log(`::warning title=Experts::${e.message}`); });
