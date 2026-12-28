// Held-out test of the measured PM2.5 corrections on the pair logs (owner, 14-16 Dec 2026; first run 28 Dec 2026). Offline: nothing
// on the page uses it, and it writes no constants. The owner decides from its numbers (CLAUDE.md rules 6 and 7).
//
// Every method is causal: run D is taken as issued at D 00 UTC + 12 h and uses only values measured before that. Methods:
//   raw       GEOS-FP
//   kalman    the station Kalman bias (kalman_replay.mjs): at a station with its own history only
//   regHour   mean log error of the region of score.mjs by local solar time (3-h bins), last 7 days, the station's own 5-degree box
//             left out, so it says what the table does at a place with no station
//   ratioHour the same as the ratio of the mean observed to the mean model value (keeps the mean, not the median)
//   other     leave-one-region-out: mean log error by solar time and by the model's value (5 classes) over all OTHER regions
//   spread    what a corrected map would show at a place without a station: the Kalman biases of the stations within 500 km, the
//             station itself (and any within 1 km) left out, weights exp(-km / L), shrunk toward 0 by the weight sum + 0.5; L 50, 100, 200 km
//   far25, far100  spread (L 100) with every station within 25 or 100 km left out: a place that far from the nearest station
//   ens       the expert ensemble (experts.mjs), scored from 7 days after the first log
// Scores per UTC day, region and lead day (µg/m³): bias, RMSE, hours above HIGH caught, false-alarm ratio, frequency bias, ETS; and the
// difference to raw with a 95 % interval from a bootstrap of whole days (few days: read the interval as a lower bound of the doubt).
// Run: node scripts/bias_test.mjs <folder of pairs-*.csv.gz> [--part own|ens] [--json out.json] [--warm 3]
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { readPairs, replay, REG, METHODS, EX } from './experts.mjs';
import { KF, ISSUE_H, HIGH, LEADS, kfStep } from './kalman_replay.mjs';
import { dropSuspects, loadPlaces, kmBetween } from './qc.mjs';

const H = 3600e3, DAY = 864e5, NR = REG.length;
export const LS = [50, 100, 200], RMAX = 500, NBMAX = 40, LAMBDA = 0.5, FAR = [25, 100];
export const OWN = ['raw', 'kalman', 'regHour', 'ratioHour', 'other', ...LS.map(l => `spread${l}`), ...FAR.map(r => `far${r}`)];
const VC = [5, 10, 20, 40];   // classes of the model value
export const bin8 = (t, lon) => Math.floor(((((t - 30 * 60e3) / H + lon / 15) % 24) + 24) % 24 / 3);

/** sums per method: day -> region -> lead -> Float64Array [n, so, sm, se, hit, miss, fa] */
export class Sums {
  constructor(methods) { this.methods = methods; this.m = new Map(); }
  add(day, reg, d, o, vals) {
    let a = this.m.get(day); if (!a) this.m.set(day, a = new Float64Array(this.methods.length * NR * LEADS * 7));
    for (let j = 0; j < vals.length; j++) { const k = ((j * NR + reg) * LEADS + d) * 7, v = vals[j];
      a[k]++; a[k + 1] += o; a[k + 2] += v; a[k + 3] += (v - o) ** 2; if (o > HIGH) a[k + (v > HIGH ? 4 : 5)]++; else if (v > HIGH) a[k + 6]++; } }
  days() { return [...this.m.keys()].sort((a, b) => a - b); }
  /** summed over days (list), regions (list) and leads (list) for method j */
  get(j, days, regs, leads) { const s = new Float64Array(7);
    for (const D of days) { const a = this.m.get(D); for (const r of regs) for (const d of leads) { const k = ((j * NR + r) * LEADS + d) * 7; for (let q = 0; q < 7; q++) s[q] += a[k + q]; } } return s; }
}
export function stats(s) {
  const [n, so, sm, se, h, m, f] = s, e = n ? (h + f) * (h + m) / n : 0, r = (x, k = 3) => (Number.isFinite(x) ? +x.toFixed(k) : null);
  return { n, bias: r((sm - so) / n, 2), rmse: r(Math.sqrt(se / n), 2), high: h + m, pod: r(h / (h + m)), far: r(f / (h + f)), fbias: r((h + f) / (h + m), 2), ets: r((h - e) / (h + m + f - e)) };
}
/** difference of method j to method 0 with the 2.5 and 97.5 % points of a day-block bootstrap */
export function diff(S, j, regs, leads, B = 1000, seed = 7) {
  const days = S.days(), A = days.map(d => [S.get(0, [d], regs, leads), S.get(j, [d], regs, leads)]), keys = ['rmse', 'pod', 'far', 'ets'];
  let x = seed; const rnd = () => (x = (x * 1664525 + 1013904223) >>> 0) / 4294967296;
  const val = idx => { const a = new Float64Array(7), b = new Float64Array(7); for (const i of idx) for (let q = 0; q < 7; q++) { a[q] += A[i][0][q]; b[q] += A[i][1][q]; }
    const p = stats(a), c = stats(b); return keys.map(k => c[k] - p[k]); };
  const d0 = val(days.map((_, i) => i)), R = keys.map(() => []);
  for (let b = 0; b < B; b++) val(days.map(() => Math.floor(rnd() * days.length))).forEach((v, k) => R[k].push(v));
  const o = {}; keys.forEach((k, i) => { const q = R[i].sort((a, b) => a - b); o[k] = [d0[i], q[Math.floor(B * 0.025)], q[Math.floor(B * 0.975)]].map(v => +v.toFixed(3)); }); return o;
}
/** neighbours of each station within RMAX km (not within 1 km), nearest NBMAX: [[index, km], ...] */
export function near(st, rmax = RMAX, nmax = NBMAX, same = 1) {
  const g = new Map(), key = (a, b) => a * 1000 + b, c = 5; st.forEach((s, i) => { const k = key(Math.floor(s.lat / c), Math.floor((s.lon + 180) / c)); let a = g.get(k); if (!a) g.set(k, a = []); a.push(i); });
  const nx = 360 / c;
  return st.map((s, i) => { const out = [], y = Math.floor(s.lat / c), x = Math.floor((s.lon + 180) / c), w = Math.min(nx / 2, Math.ceil(rmax / 111.32 / c / Math.max(0.1, Math.cos(Math.min(89, Math.abs(s.lat) + c) * Math.PI / 180))));
    for (let dy = -1; dy <= 1; dy++) for (let dx = -w; dx <= w; dx++) for (const j of g.get(key(y + dy, ((x + dx) % nx + nx) % nx)) || []) { if (j === i) continue; const km = kmBetween(s.lat, s.lon, st[j].lat, st[j].lon); if (km <= rmax && km > same) out.push([j, km]); }
    return out.sort((a, b) => a[1] - b[1]).slice(0, nmax); });
}
export const spreadOf = (nb, b, L) => { let sw = 0, s = 0; for (const [j, km] of nb) { const v = b[j]; if (v !== v) continue; const w = Math.exp(-km / L); sw += w; s += w * v; } return sw ? s / (sw + LAMBDA) : 0; };

/** the causal test of the methods of OWN */
export function own(P, warmDays = 3) {
  const { n, T, O, S, B, st } = P, SM = new Sums(OWN), NB = near(st), NF = FAR.map(r => near(st, RMAX, NBMAX, r)), sh = (s, c) => (c ? s / (c + EX.shrinkK) : 0);
  const runOf = (t, d) => Math.floor((t - 30 * 60e3) / DAY) * DAY - d * DAY, R = new Float32Array(n).fill(NaN), M = new Float32Array(n).fill(NaN);
  for (let i = 0; i < n; i++) for (let d = 0; d < LEADS; d++) { const v = B[i * LEADS + d]; if (v === v && runOf(T[i], d) + ISSUE_H * H < T[i]) { R[i] = Math.log(O[i] + 1) - Math.log(v + 1); M[i] = v; break; } }
  const kst = new Array(st.length).fill(null); let kp = 0; const vc = v => { let k = 0; while (k < VC.length && v > VC[k]) k++; return k; };
  for (let D = runOf(T[0], 0); D <= runOf(T[n - 1], 0); D += DAY) {
    const I = D + ISSUE_H * H; for (; kp < n && T[kp] < I; kp++) if (R[kp] === R[kp]) kst[S[kp]] = kfStep(kst[S[kp]], R[kp], T[kp]);
    if (I - T[0] < warmDays * DAY) continue;
    // region x solar time sums [log error, n, obs, model], the same per 5-degree box to take the box out, and by region x time x model class
    const G = new Float64Array(NR * 8 * 4), X = new Map(), C = new Float64Array(NR * 8 * 5 * 2), all = new Float64Array(8 * 5 * 2);
    let a = 0, b = n; const t0 = I - 7 * DAY; while (a < b) { const m = (a + b) >> 1; if (T[m] < t0) a = m + 1; else b = m; }
    for (let i = a; i < n && T[i] < I; i++) { const r = R[i]; if (r !== r) continue; const s = st[S[i]], h = bin8(T[i], s.lon), k = (s.reg * 8 + h) * 4, xk = s.reg * 1e7 + (s.box + 50000) * 10 + h;
      let x = X.get(xk); if (!x) X.set(xk, x = new Float64Array(4)); const v = [r, 1, O[i], M[i]]; for (let q = 0; q < 4; q++) { G[k + q] += v[q]; x[q] += v[q]; }
      const c = h * 5 + vc(M[i]); C[(s.reg * 40 + c) * 2] += r; C[(s.reg * 40 + c) * 2 + 1]++; all[c * 2] += r; all[c * 2 + 1]++; }
    const kb = new Float64Array(st.length).fill(NaN); kst.forEach((k, i) => { if (k && I - k.t <= KF.maxGapH * H) kb[i] = k.b; });
    const sp = [...LS.map(L => Float64Array.from(NB, nb => spreadOf(nb, kb, L))), ...NF.map(N => Float64Array.from(N, nb => spreadOf(nb, kb, 100)))];
    a = 0; b = n; while (a < b) { const m = (a + b) >> 1; if (T[m] <= I) a = m + 1; else b = m; }
    for (let i = a; i < n; i++) { const d = Math.floor((T[i] - 30 * 60e3) / DAY) - D / DAY; if (d >= LEADS) break; if (d < 0) continue; const v = B[i * LEADS + d]; if (v !== v) continue;
      const si = S[i], s = st[si], h = bin8(T[i], s.lon), k = (s.reg * 8 + h) * 4, x = X.get(s.reg * 1e7 + (s.box + 50000) * 10 + h), q = j => G[k + j] - (x ? x[j] : 0);
      const c = h * 5 + vc(v), ck = (s.reg * 40 + c) * 2, f = Math.exp(-(T[i] - I) / H / KF.efoldH), fc = r => Math.max(0, (v + 1) * Math.exp(r) - 1), nq = q(1), z = 20 * (nq ? q(3) / nq : 1);
      SM.add(Math.floor((T[i] - 30 * 60e3) / DAY) * DAY, s.reg, d, O[i], [v, fc((kb[si] === kb[si] ? kb[si] : 0) * f), fc(sh(q(0), nq)), v * (nq ? (q(2) + z) / (q(3) + z) : 1),
        fc(sh(all[c * 2] - C[ck], all[c * 2 + 1] - C[ck + 1])), ...sp.map(y => fc(y[si] * f))]); }
  }
  return SM;
}

export function report(S, regsOf = REG, B = 1000) {
  const out = { days: S.days().map(d => new Date(d).toISOString().slice(0, 10)), high: HIGH, world: {}, region: {} }, all = REG.map((_, i) => i);
  for (const [name, regs] of [['World', all], ...regsOf.map((r, i) => [r, [i]])]) for (const [ln, leads] of [['1', [0]], ['2', [1]], ['3', [2]], ['4-5', [3, 4]], ['6-10', [5, 6, 7, 8, 9]]]) {
    const base = S.get(0, S.days(), regs, leads); if (!base[0]) continue; const row = {};
    S.methods.forEach((m, j) => { row[m] = { ...stats(S.get(j, S.days(), regs, leads)), ...(j ? { d: diff(S, j, regs, leads, B) } : {}) }; });
    if (name === 'World') out.world[ln] = row; else (out.region[name] ||= {})[ln] = row; }
  return out;
}
const sig = x => (x[1] > 0 || x[2] < 0 ? '*' : '');
export function print(R) {
  const line = (l, row) => { for (const [m, s] of Object.entries(row)) console.log(`${l.padEnd(5)} ${m.padEnd(10)} n ${String(s.n).padStart(8)} bias ${String(s.bias).padStart(6)} rmse ${String(s.rmse).padStart(6)}${s.d ? sig(s.d.rmse) : ' '} pod ${s.pod}${s.d ? sig(s.d.pod) : ''} far ${s.far}${s.d ? sig(s.d.far) : ''} fbias ${s.fbias} ets ${s.ets}${s.d ? sig(s.d.ets) : ''}`); };
  console.log(`days ${R.days[0]} to ${R.days.at(-1)} (${R.days.length}), high > ${R.high}; * = 95 % interval of the difference to raw excludes 0`);
  for (const [l, row] of Object.entries(R.world)) line(l, row);
  for (const [r, L] of Object.entries(R.region)) { console.log(`-- ${r}`); for (const [l, row] of Object.entries(L)) if (['1', '3', '4-5'].includes(l)) line(l, row); }
}

async function main() {
  const dir = process.argv[2], arg = k => { const j = process.argv.indexOf(k); return j > 0 ? process.argv[j + 1] : null; };
  if (!dir) { console.log('usage: node scripts/bias_test.mjs <folder of pairs-*.csv.gz> [--part own|ens] [--json out.json]'); process.exit(1); }
  const files = (await fs.readdir(dir)).filter(f => /^pairs-\d{8}-\d{2}\.csv\.gz$/.test(f)).sort(), texts = await Promise.all(files.map(async f => zlib.gunzipSync(await fs.readFile(path.join(dir, f))).toString()));
  const D = dropSuspects(texts, await loadPlaces()), P = readPairs(D.texts); texts.length = 0; D.texts.length = 0;
  let S; if (arg('--part') === 'ens') { S = new Sums(METHODS); replay(P, EX, ISSUE_H, (day, reg, d, o, v) => S.add(day, reg, d, o, v)); } else S = own(P, +(arg('--warm') || 3));
  const R = report(S); print(R); if (arg('--json')) await fs.writeFile(arg('--json'), JSON.stringify(R));
}
if (import.meta.url === `file://${process.argv[1]}`) main();
