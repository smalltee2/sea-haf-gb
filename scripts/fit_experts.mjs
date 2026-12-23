// Fit of the constants of the multi-level expert ensemble (scripts/experts.mjs). Owner, 16 Dec 2026: "ค่าคงที่ในการปรับ เบื้องต้นใช้จาก
// sea-haf แต่หลังจากการเรียนรู้สามารถปรับได้ตามข้อมูลจริง" (start with SEA-HAF's constants, then adjust them to the real data).
//
// Constants fitted: the Kalman expert's Q, R and fade (e-fold hours), the shrinkage k of the level means, and the weighting's eta,
// share and limit (clip). Windows of the levels and the issue time stay as they are.
// Method: the scored days of the replay (after the 7 days of warm-up) are split in time: the earlier two thirds fit, the later
// third tests. Coordinate search on the fit days, each constant over a few values with the others held (two passes), minimising
// the ensemble's RMSE (µg/m³) at lead days 1-5 (the days the page shows). The test then compares the fitted constants with
// SEA-HAF's on the test days, which neither saw: they pass only with a lower RMSE, at least as many hours above 35.4 caught and
// a false-alarm ratio no larger (the gate of SEA-HAF's fits; CLAUDE.md rule 6). Where they do not pass, SEA-HAF's stay.
// The search stops after 25 min with the best so far (the hourly job has 75 min). Needs at least MIN_DAYS full scored days (fewer: nothing is
// written and SEA-HAF's stay). Only full UTC days count and are used (owner, 22 Dec 2026): the hours scored right after the warm-up and the
// day still running are left out (fullDays); before, they counted as days and the minimum was reached about 1.5 days early.
// Writes <out> (default data/experts-fit.json, kept in the cache, not published): { built, pass, note, cfg, days, fit, test }.
// Run: node scripts/fit_experts.mjs <folder of pairs-*.csv.gz> [out.json]
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { readPairs, replay, sumDays, EX } from './experts.mjs';
import { dropSuspects, loadPlaces } from './qc.mjs';

export const MIN_DAYS = 14;
export const GRID = { 'kf.Q': [0.005, 0.01, 0.02, 0.05, 0.1], 'kf.R': [0.05, 0.15, 0.4], 'kf.efoldH': [24, 48, 96, 240], shrinkK: [5, 20, 80],
  eta: [0.5, 1, 2, 5], share: [0.01, 0.05, 0.2], clip: [Math.LN2, Math.log(3), Math.log(5)] };
const DAY = 864e5, HOUR = 3600e3;

const setP = (p, k, v) => (k.startsWith('kf.') ? { ...p, kf: { ...p.kf, [k.slice(3)]: v } } : { ...p, [k]: v });
const getP = (p, k) => (k.startsWith('kf.') ? p.kf[k.slice(3)] : p[k]);

/** the days of a replay (ms of 00 UTC, sorted) that lie wholly between the end of the warm-up and the newest value; a day holds the
 *  hour means stamped 01:00 to 24:00 UTC (at their end), as in experts.mjs */
export function fullDays(days, first, last, warmDays = EX.warmDays) {
  return [...days].filter(d => d + HOUR >= first + warmDays * DAY && last >= d + DAY - HOUR / 2).sort((a, b) => a - b);
}

/** P (readPairs) -> { pass, note, cfg, days, fit, test } or null when too few days */
export function fit(P, grid = GRID, minDays = MIN_DAYS, log = () => {}, budgetMs = Infinity) {
  const base = replay(P, EX), dayList = base ? fullDays(base.days.keys(), P.T[0], P.T[P.n - 1]) : [];
  if (dayList.length < minDays) return { pass: false, note: `${dayList.length} full scored days, ${minDays} needed`, days: dayList.length };
  const cut = dayList[Math.floor(dayList.length * 2 / 3)], first = dayList[0], end = dayList[dayList.length - 1] + DAY;
  const score = (p, from, to) => sumDays((p === EX ? base : replay(P, p)).days, from, to);
  let best = EX, bestR = score(EX, first, cut).ens.rmse; const t0 = Date.now();
  search: for (let pass = 0; pass < 2; pass++) for (const k of Object.keys(grid)) for (const v of grid[k]) {
    if (Date.now() - t0 > budgetMs) { log('  time budget reached: the search stops with the best so far'); break search; }
    if (getP(best, k) === v) continue;
    const p = setP(best, k, v), r = score(p, first, cut).ens.rmse;
    if (r < bestR - 1e-9) { best = p; bestR = r; log(`  ${k} = ${+v.toFixed(4)}: fit RMSE ${r}`); }
  }
  const tE = score(EX, cut, end).ens, tF = best === EX ? tE : score(best, cut, end).ens;
  const pass = best !== EX && tF.rmse < tE.rmse && tF.hits >= tE.hits && (tF.far ?? 0) <= (tE.far ?? 0);
  const cfg = { kf: { Q: best.kf.Q, R: best.kf.R, efoldH: best.kf.efoldH }, shrinkK: best.shrinkK, eta: best.eta, share: best.share, clip: +best.clip.toFixed(4) };
  const d = x => new Date(x).toISOString().slice(0, 10);
  return { pass, cfg, days: dayList.length, fitDays: `${d(first)} – ${d(cut - DAY)}`, testDays: `${d(cut)} – ${d(end - DAY)}`,
    fit: { seahaf: score(EX, first, cut).ens, fitted: score(best, first, cut).ens }, test: { seahaf: tE, fitted: tF },
    note: best === EX ? "SEA-HAF's constants were best on the fit days" : pass ? `better on the test days ${d(cut)} – ${d(end - DAY)}` : 'not better on the test days: SEA-HAF\'s kept' };
}

async function main() {
  const dir = process.argv[2], out = process.argv[3] || path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'data', 'experts-fit.json');
  if (!dir) { console.log('usage: node scripts/fit_experts.mjs <folder of pairs-*.csv.gz> [out.json]'); process.exit(1); }
  const files = (await fs.readdir(dir)).filter(f => /^pairs-\d{8}-\d{2}\.csv\.gz$/.test(f)).sort();
  // suspect station-days of the station check left out, as in the scores (owner, 20 Dec 2026)
  const D = dropSuspects(await Promise.all(files.map(async f => zlib.gunzipSync(await fs.readFile(path.join(dir, f))).toString())), await loadPlaces());
  const P = readPairs(D.texts); D.texts.length = 0;
  console.log(`fit_experts: ${D.dropped} pairs of ${D.stationDays} suspect station-days and ${D.hours} spike or stuck hours left out (scripts/qc.mjs)`);
  const t0 = Date.now(), r = fit(P, GRID, MIN_DAYS, console.log, 25 * 60e3);
  if (!r.cfg) { console.log(`fit_experts: ${r.note}; SEA-HAF's constants stay`); return; }
  const f = s => `RMSE ${s.rmse}, caught ${s.hits} of ${s.hits + s.miss}, false-alarm ratio ${s.far}`;
  console.log(`fit_experts (${Math.round((Date.now() - t0) / 1e3)} s): fit ${r.fitDays}, test ${r.testDays}; constants ${JSON.stringify(r.cfg)}`);
  console.log(`  test, SEA-HAF's: ${f(r.test.seahaf)}\n  test, fitted:    ${f(r.test.fitted)}\n  ${r.pass ? 'PASS: experts.mjs uses the fitted constants' : 'no pass: ' + r.note}`);
  await fs.writeFile(out, JSON.stringify({ built: Date.now(), ...r }));
}
if (import.meta.url === `file://${process.argv[1]}`) main().catch(e => { console.log('fit_experts: ' + e.message); if (process.env.GITHUB_ACTIONS) console.log(`::warning title=Expert fit::${e.message}`); });
