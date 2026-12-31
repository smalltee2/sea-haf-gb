// Fit of the 9-km downscaling (see the downscaling block of scripts/grid.mjs), once a day, on the station pairs of the last
// FIT_DAYS days (pair logs with the native bilinear value, header "...,obs,b0,..."; the first lead with a value is used).
//
//   y = ln(obs + 1) - ln(model + 1)   at each station-hour, model = bilinear GEOS-FP at the station
//   x = the sub-grid anomalies of the station's fine cell (scripts/downscale.mjs)
// Each station gives one mean of y and x for local day and one for night (so a station counts once, however many hours it
// reports), and a ridge regression with an intercept is fitted on them, day and night apart. The intercept (the model's mean
// bias) is not applied: the factor only spreads the model's value inside its cells.
//
// Test, leave one region out: for each region of scripts/score.mjs with at least MIN_REG stations, β is fitted on the other
// regions and applied to the region's station-hours. The β are published (used = true) only when, pooled over the left-out
// regions, the downscaled values have a lower RMSE than the bilinear model, catch at least as many hours above 35.4 µg/m³ and
// have no larger false-alarm share. Otherwise "beta" is 0, used = false and the reason is kept: "Auto" then stays at GEOS-FP's
// 28-km cells, while the 9-km grid chosen by hand still shows the fitted β ("fitted"; owner, 14 Dec 2026).
// Writes <DATA>/ds/fit.json (published; the page shows the test beside the 9-km layer).
// Run: node scripts/fit_downscale.mjs <folder of pairs-*.csv.gz> [--force]
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { FGRID, XNAMES, XSCALE, dsFactor, fineOf, isDay } from './grid.mjs';
import { loadCov, anomalyCodes, aodComposite, aodCodes, xAt } from './downscale.mjs';
import { HIGH, REGIONS, regionName } from './score.mjs';
import { QC, dropSuspects, loadPlaces } from './qc.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..'), DATA = process.env.GB_DATA || path.join(ROOT, 'data');
export const FIT_DAYS = 14, MIN_ST = 100, MIN_REG = 5, LAMBDA = 0.01;

/** pair-log CSV texts -> rows { t, loc, lat, lon, obs, m } (native logs only; one row per station and hour) */
export function readPairs(texts) {
  const seen = new Set(), rows = [];
  for (const txt of texts) {
    const lines = txt.split('\n'), head = lines[0].split(','), b = head.indexOf('b0'); if (b < 0) continue;
    for (const line of lines.slice(1)) {
      if (!line) continue; const c = line.split(','), key = c[1] + '|' + c[0]; if (seen.has(key)) continue;
      let m = null; for (let d = b; d < c.length; d++) if (c[d] !== '') { m = +c[d]; break; }
      const obs = +c[4]; if (m == null || !(m >= 0) || !(obs >= 0) || obs > 1000) continue;
      seen.add(key); rows.push({ t: Date.parse(c[0]), loc: c[1], lat: +c[2], lon: +c[3], obs, m });
    }
  }
  return rows;
}

/** ridge regression with an unpenalised intercept on standardised x: returns { a (intercept), beta (per unit of x) } */
export function ridge(X, y, lambda = LAMBDA) {
  const n = y.length, p = X[0]?.length || 0; if (n < p + 2) return { a: 0, beta: new Array(p).fill(0) };
  const mx = new Array(p).fill(0), sx = new Array(p).fill(0); let my = 0;
  for (let r = 0; r < n; r++) { my += y[r] / n; for (let k = 0; k < p; k++) mx[k] += X[r][k] / n; }
  for (let r = 0; r < n; r++) for (let k = 0; k < p; k++) sx[k] += (X[r][k] - mx[k]) ** 2 / n;
  const sd = sx.map(v => Math.sqrt(v) || 1), A = Array.from({ length: p }, () => new Array(p + 1).fill(0));
  for (let r = 0; r < n; r++) { const z = X[r].map((v, k) => (v - mx[k]) / sd[k]), e = y[r] - my;
    for (let i = 0; i < p; i++) { A[i][p] += z[i] * e; for (let j = 0; j < p; j++) A[i][j] += z[i] * z[j]; } }
  for (let i = 0; i < p; i++) A[i][i] += lambda * n;
  for (let i = 0; i < p; i++) {             // Gauss-Jordan with partial pivots
    let q = i; for (let r = i + 1; r < p; r++) if (Math.abs(A[r][i]) > Math.abs(A[q][i])) q = r; [A[i], A[q]] = [A[q], A[i]];
    for (let r = 0; r < p; r++) if (r !== i) { const f = A[r][i] / A[i][i]; for (let c = i; c <= p; c++) A[r][c] -= f * A[i][c]; }
  }
  const bz = A.map((row, i) => row[p] / row[i]), beta = bz.map((v, k) => v / sd[k]);
  return { a: my - beta.reduce((s, v, k) => s + v * mx[k], 0), beta };
}

/** station means of y and x, day and night apart: { day: [{loc, reg, x, y, n}], night: [...] } */
function stationMeans(rows) {
  const M = new Map();
  for (const r of rows) { const k = `${r.loc}|${r.day ? 1 : 0}`; let s = M.get(k);
    if (!s) M.set(k, s = { loc: r.loc, reg: r.reg, day: r.day, x: r.x.map(() => 0), y: 0, n: 0 });
    // x is summed too: the static inputs are the same every hour, but the AOD input changes from day to day (it was the first
    // hour's value until 17 Dec 2026)
    for (let q = 0; q < r.x.length; q++) s.x[q] += r.x[q];
    s.y += Math.log(r.obs + 1) - Math.log(r.m + 1); s.n++; }
  const out = { day: [], night: [] };
  for (const s of M.values()) { s.y /= s.n; s.x = s.x.map(v => v / s.n); out[s.day ? 'day' : 'night'].push(s); }
  return out;
}
// m: the number of leading inputs fitted (3: population, elevation, lights; 4: with the AOD); the others keep β = 0
const fitSet = (S, m) => { const f = ridge(S.map(s => s.x.slice(0, m).map((v, k) => v / XSCALE[k])), S.map(s => s.y));
  return { a: f.a, beta: XNAMES.map((_, k) => (k < m ? Math.round(f.beta[k] * 1000) / 1000 : 0)) }; };

const acc = () => ({ n: 0, se0: 0, se1: 0, hit0: 0, miss0: 0, fa0: 0, hit1: 0, miss1: 0, fa1: 0, st: new Set() });
function addRow(s, r, ds) {
  s.n++; s.st.add(r.loc); s.se0 += (r.m - r.obs) ** 2; s.se1 += (ds - r.obs) ** 2; const o = r.obs > HIGH;
  if (o && r.m > HIGH) s.hit0++; else if (o) s.miss0++; else if (r.m > HIGH) s.fa0++;
  if (o && ds > HIGH) s.hit1++; else if (o) s.miss1++; else if (ds > HIGH) s.fa1++;
}
const r2 = x => Math.round(x * 100) / 100;
function finCv(s) {
  const far = (h, f) => (h + f ? r2(f / (h + f)) : null);
  return { n: s.n, stations: s.st.size, rmseModel: r2(Math.sqrt(s.se0 / s.n)), rmse9km: r2(Math.sqrt(s.se1 / s.n)),
    model: { hit: s.hit0, miss: s.miss0, fa: s.fa0, far: far(s.hit0, s.fa0) }, km9: { hit: s.hit1, miss: s.miss1, fa: s.fa1, far: far(s.hit1, s.fa1) } };
}

/** rows with x (anomaly codes), reg and day -> { beta: {day, night}, a: {day, night}, cv, used, reason } */
export function fitAndTest(rows, m = 3) {
  const S = stationMeans(rows), nd = S.day.length, nn = S.night.length;
  const full = { day: fitSet(S.day, m), night: fitSet(S.night, m) };
  const regs = REGIONS.map(([r]) => r).filter(r => new Set(S.day.concat(S.night).filter(s => s.reg === r).map(s => s.loc)).size >= MIN_REG);
  const cv = {}, pool = acc();
  for (const reg of regs) {
    const f = { day: fitSet(S.day.filter(s => s.reg !== reg), m), night: fitSet(S.night.filter(s => s.reg !== reg), m) }, a = acc();
    for (const r of rows) if (r.reg === reg) { const ds = r.m * dsFactor(r.x, f[r.day ? 'day' : 'night'].beta); addRow(a, r, ds); addRow(pool, r, ds); }
    cv[reg] = finCv(a);
  }
  const P = pool.n ? finCv(pool) : null; let used = false, reason;
  if (nd < MIN_ST || nn < MIN_ST) reason = `too few stations (day ${nd}, night ${nn}; ${MIN_ST} needed)`;
  else if (regs.length < 2) reason = 'fewer than 2 regions to leave out';
  else if (!(P.rmse9km < P.rmseModel)) reason = `RMSE not lower (${P.rmse9km} vs ${P.rmseModel})`;
  else if (P.km9.hit < P.model.hit) reason = `fewer high hours caught (${P.km9.hit} vs ${P.model.hit})`;
  else if ((P.km9.far ?? 0) > (P.model.far ?? 0)) reason = `larger false-alarm share (${P.km9.far} vs ${P.model.far})`;
  else { used = true; reason = 'passed the leave-one-region-out test'; }
  return { stations: { day: nd, night: nn }, fitted: { day: full.day.beta, night: full.night.beta }, intercept: { day: r2(full.day.a), night: r2(full.night.a) },
    beta: used ? { day: full.day.beta, night: full.night.beta } : { day: XNAMES.map(() => 0), night: XNAMES.map(() => 0) }, used, reason, cv: { pooled: P, regions: cv } };
}

async function main() {
  const dir = process.argv[2]; if (!dir) throw new Error('usage: node scripts/fit_downscale.mjs <folder of pairs-*.csv.gz>');
  const out = path.join(DATA, 'ds', 'fit.json'), old = JSON.parse(await fs.readFile(out, 'utf8').catch(() => 'null'));
  // 23.5 h: once a day at the same hour. It was 20 h, and the 21st hourly run after a fit was the first to find it older than that,
  // so the fit came every 21 h and moved round the clock (21-30 Dec 2026: 10:23, 06:23, 02:36, 23:15, 19:23, ... UTC; twice on 23 and 29 Dec)
  if (old && Date.now() - old.built < 23.5 * 3600e3 && !process.argv.includes('--force')) return;
  const cut = new Date(Date.now() - FIT_DAYS * 86400e3).toISOString().slice(0, 10).replace(/-/g, '');
  // 6 days more are read for the station check's 7-day window; its suspect station-days are left out (owner, 20 Dec 2026)
  const cutQc = new Date(Date.now() - (FIT_DAYS + QC.days - 1) * 86400e3).toISOString().slice(0, 10).replace(/-/g, '');
  const files = (await fs.readdir(dir).catch(() => [])).filter(f => /^pairs-\d{8}-\d{2}\.csv\.gz$/.test(f) && f.slice(6, 14) >= cutQc).sort();
  const texts = []; for (const f of files) texts.push(zlib.gunzipSync(await fs.readFile(path.join(dir, f))).toString());
  const D = dropSuspects(texts, await loadPlaces()), t0cut = Date.parse(cut.slice(0, 4) + '-' + cut.slice(4, 6) + '-' + cut.slice(6) + 'T00:00Z');
  const rows = readPairs(D.texts).filter(r => r.t >= t0cut); if (!rows.length) return console.log('fit_downscale: no native pair logs yet');
  console.log(`fit_downscale: ${D.dropped} pairs of ${D.stationDays} suspect station-days and ${D.hours} spike or stuck hours left out (scripts/qc.mjs)`);
  const X = anomalyCodes(await loadCov()), ka = XNAMES.indexOf('aod');
  // the AOD input of a station-hour is the anomaly of the 10-day VIIRS mean before its UTC day (as a forecast would have it)
  const aodDir = process.env.GB_AOD || path.join(dir, '..', 'aod'), A = new Map(); let aodRows = 0;
  for (const day of [...new Set(rows.map(r => Math.floor(r.t / 864e5)))]) A.set(day, aodCodes(await aodComposite(aodDir, day * 864e5)));
  for (const r of rows) { r.x = xAt(X, r.lat, r.lon); r.reg = regionName(r.lat, r.lon); r.day = isDay(r.t, r.lon);
    const c = A.get(Math.floor(r.t / 864e5)); if (c) { const [J, I] = fineOf(r.lat, r.lon); r.x[ka] = c[J * FGRID.nx + I]; aodRows++; } }
  // the static inputs, and the same with the AOD: the AOD is kept only if it does better in the same leave-one-region-out test
  const base = fitAndTest(rows, 3), withAod = aodRows ? fitAndTest(rows, 4) : null, B = base.cv.pooled, W = withAod && withAod.cv.pooled;
  let aodGain = false, aodReason = aodRows ? '' : 'no VIIRS AOD files yet';
  if (W && B) { if (!(W.rmse9km < B.rmse9km)) aodReason = `RMSE not lower with AOD (${W.rmse9km} vs ${B.rmse9km})`;
    else if (W.km9.hit < B.km9.hit) aodReason = `fewer high hours caught with AOD (${W.km9.hit} vs ${B.km9.hit})`;
    else if ((W.km9.far ?? 0) > (B.km9.far ?? 0)) aodReason = `larger false-alarm share with AOD (${W.km9.far} vs ${B.km9.far})`;
    else { aodGain = true; aodReason = 'AOD lowers the left-out RMSE'; } }
  // the time range by a loop: Math.min(...times) overflows the call stack beyond about 120 000 pairs (it did from 15 Dec 2026 19 UTC)
  const res = aodGain ? withAod : base; let t0 = Infinity, t1 = -Infinity; for (const r of rows) { if (r.t < t0) t0 = r.t; if (r.t > t1) t1 = r.t; }
  res.aod = { rows: aodRows, gain: aodGain, reason: aodReason, fitted: withAod ? withAod.fitted : null, cv: W };
  const json = { built: Date.now(), from: new Date(t0).toISOString().slice(0, 13), to: new Date(t1).toISOString().slice(0, 13),
    pairs: rows.length, names: XNAMES, high: HIGH, ...res };
  await fs.mkdir(path.dirname(out), { recursive: true }); await fs.writeFile(out, JSON.stringify(json));
  const P = res.cv.pooled;
  console.log(`fit_downscale: ${rows.length} pairs, stations day ${res.stations.day} night ${res.stations.night}; fitted β day ${res.fitted.day} night ${res.fitted.night}; ` +
    `${res.used ? 'USED' : 'not used'}: ${res.reason}; AOD (${aodRows} rows): ${aodGain ? 'kept' : 'not kept'}, ${aodReason}` + (P ? `; left-out RMSE ${P.rmse9km} vs model ${P.rmseModel}, high hours ${P.km9.hit}/${P.model.hit}, FAR ${P.km9.far}/${P.model.far}` : ''));
  for (const [reg, c] of Object.entries(res.cv.regions)) console.log(`  ${reg}: n ${c.n} (${c.stations} st) RMSE ${c.rmse9km} vs ${c.rmseModel}; high ${c.km9.hit}/${c.model.hit}, fa ${c.km9.fa}/${c.model.fa}`);
}
if (import.meta.url === `file://${process.argv[1]}`) main().catch(e => { console.log(`fit_downscale: failed: ${e.message}`); if (process.env.GITHUB_ACTIONS) console.log(`::warning title=Downscale fit::${e.message}`); });
