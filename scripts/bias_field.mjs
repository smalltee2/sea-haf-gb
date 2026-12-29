// The measured PM2.5 correction of the page, days 1-3 (owner, 28 Dec 2026: "ทำเลยทั้งสองเรื่อง", after the tests of scripts/bias_test.mjs).
//
// 1. Station bias: the station Kalman filter of kalman_replay.mjs (log ratio measured / GEOS-FP, constants of SEA-HAF), run over the pair
//    logs of the last days up to now; the suspect stations and hours of qc.mjs are left out.
// 2. Field: at every cell of GEOS-FP's own grid the mean bias of the stations within RMAX km, weights kern(km), shrunk toward 0 by the
//    weight LAMBDA: far from every station the field is 0 and the value stays the model's.
// 3. The page shows (v + 1) · exp(field · fade(h)) - 1, h = hours after `at` (0 before it); fade falls by e in 48 h and is taken to 0
//    between 72 and 84 h. It is applied on the 55-km and 28-km grids, never on top of the 9-km downscaling (its factor and the station
//    bias would count the same sub-grid part twice; untested together).
// 4. Gate, once a day: the same code replayed on the last GATE.days days, issued at 12 UTC with the values before it only, scored at each
//    station with that station left out of the field (what a place without a station gets). A region (score.mjs) is on while it has at
//    least GATE.minN pairs, its RMSE over days 1-3 is lower than the raw model's and its ETS of hours above HIGH is not lower (the ETS
//    counts only from GATE.minHigh measured high hours); the stations of a region that is off are not used in the field (the replay
//    itself still uses them). When the world as a whole fails, nothing is corrected. Don't loosen it or switch a region on by hand.
// Writes <DATA>/corr/b.bin (one byte per NGRID cell, deflated: field = (code - 127) / 40), the "corr" part of latest.json and
// <DATA>/state/corr-gate.json. A failed check takes the correction off the page (raw values); when a run cannot read the logs the last
// field stays for KEEP_H hours (its fade runs from its own `at`), then it is taken off too.
// Chosen on the logs of 14-28 Dec 2026 (--test; README "Measured correction"): RMAX 300 instead of 500 and the near term (stations of the same
// or the next cell count most) were better at every lead day, at the stations and at places left out.
// Run: node scripts/bias_field.mjs <folder of pairs-*.csv.gz> [--gate: judge now] [--test: print the variants]
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { NGRID } from './grid.mjs';
import { readPairs, REG } from './experts.mjs';
import { KF, ISSUE_H, HIGH, LEADS, kfStep } from './kalman_replay.mjs';
import { dropSuspects, loadPlaces, kmBetween } from './qc.mjs';

const H = 3600e3, DAY = 864e5, KEEP_H = 6;
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..'), DATA = process.env.GB_DATA || path.join(ROOT, 'data');
const warn = m => { console.log('correction: ' + m); if (process.env.GITHUB_ACTIONS) console.log(`::warning title=Correction::${m}`); };
export const FIELD = { L: 100, near: 10, Ln: 20, rmax: 300, lambda: 0.5, bmax: 3 };
export const FADE = { efoldH: KF.efoldH, fullH: 72, zeroH: 84 };
export const GATE = { days: 14, minDays: 3, minN: 5000, minHigh: 200, everyH: 23 };
export const kern = (km, p = FIELD) => (km >= p.rmax ? 0 : (Math.exp(-km / p.L) + p.near * Math.exp(-km / p.Ln)) * (1 - (km / p.rmax) ** 2));
export const fade = (h, p = FADE) => (h <= 0 ? 1 : h >= p.zeroH ? 0 : Math.exp(-h / p.efoldH) * (h <= p.fullH ? 1 : (p.zeroH - h) / (p.zeroH - p.fullH)));
export const correctV = (v, b) => Math.max(0, (v + 1) * Math.exp(b) - 1);
export const enc = b => Math.max(0, Math.min(254, Math.round(b * 40) + 127));

/** the native cells within p.rmax of a point: calls fn(index, weight) */
function cellsOf(lat, lon, p, fn) {
  const { ny, nx, dlat, dlon } = NGRID, j0 = Math.max(0, Math.ceil((lat - p.rmax / 111.2 + 90) / dlat)), j1 = Math.min(ny - 1, Math.floor((lat + p.rmax / 111.2 + 90) / dlat));
  for (let j = j0; j <= j1; j++) { const la = -90 + j * dlat, c = Math.cos(la * Math.PI / 180), w = Math.min(nx / 2 - 1, Math.ceil(p.rmax / 111.2 / Math.max(0.02, Math.min(c, Math.cos(lat * Math.PI / 180))) / dlon)), i0 = Math.round((lon + 180) / dlon);
    for (let i = i0 - w; i <= i0 + w; i++) { const k = kern(kmBetween(lat, lon, la, -180 + i * dlon), p); if (k > 1e-4) fn(j * nx + ((i % nx) + nx) % nx, k); } }
}
/** stations [{lat, lon}], bias (NaN: none) -> { W, S }: the weight and weight x bias sums per native cell */
export function sums(st, b, p = FIELD) {
  const W = new Float32Array(NGRID.ny * NGRID.nx), S = new Float32Array(NGRID.ny * NGRID.nx);
  st.forEach((s, k) => { const v = b[k]; if (v === v) cellsOf(s.lat, s.lon, p, (q, w) => { W[q] += w; S[q] += w * v; }); });
  return { W, S };
}
export const fieldOf = (F, p = FIELD) => Float32Array.from(F.W, (w, q) => (w > 1e-3 ? Math.max(-p.bmax, Math.min(p.bmax, F.S[q] / (w + p.lambda))) : 0));
/** the four native cells around a point and their weights (bilinear, as pairs.mjs reads the model) */
export function corners(lat, lon) {
  const fy = (lat + 90) / NGRID.dlat, fx = (lon + 180) / NGRID.dlon, j = Math.max(0, Math.min(NGRID.ny - 2, Math.floor(fy))), i = Math.floor(fx), wy = fy - j, wx = fx - i, a = ((i % NGRID.nx) + NGRID.nx) % NGRID.nx, b = (a + 1) % NGRID.nx;
  return [[j * NGRID.nx + a, (1 - wx) * (1 - wy)], [j * NGRID.nx + b, wx * (1 - wy)], [(j + 1) * NGRID.nx + a, (1 - wx) * wy], [(j + 1) * NGRID.nx + b, wx * wy]];
}
const cellPos = q => [-90 + Math.floor(q / NGRID.nx) * NGRID.dlat, -180 + (q % NGRID.nx) * NGRID.dlon];
/** the field at each station, with the station itself (and any within 1 km) left out when loo */
export function atStations(st, b, F, p = FIELD, loo = true) {
  const near = new Map(); if (loo) st.forEach((s, k) => { if (b[k] !== b[k]) return; const y = Math.round(s.lat * 50), x = Math.round(s.lon * 50), q = y * 1e5 + x; let a = near.get(q); if (!a) near.set(q, a = []); a.push(k); });
  return Float64Array.from(st, s => { const out = []; if (loo) { const y = Math.round(s.lat * 50), x = Math.round(s.lon * 50), dx = Math.min(200, Math.ceil(0.5 / Math.max(0.01, Math.cos(s.lat * Math.PI / 180))));
      for (let a = -1; a <= 1; a++) for (let c = -dx; c <= dx; c++) for (const j of near.get((y + a) * 1e5 + x + c) || []) if (kmBetween(s.lat, s.lon, st[j].lat, st[j].lon) <= 1) out.push(j); }
    let v = 0; for (const [q, w] of corners(s.lat, s.lon)) { let W = F.W[q], S = F.S[q]; if (out.length) { const [la, lo] = cellPos(q); for (const j of out) { const k = kern(kmBetween(st[j].lat, st[j].lon, la, lo), p); W -= k; S -= k * b[j]; } }
      v += w * (W > 1e-3 ? Math.max(-p.bmax, Math.min(p.bmax, S / (W + p.lambda))) : 0); } return v; });
}

const runOf = (t, d) => Math.floor((t - 30 * 60e3) / DAY) * DAY - d * DAY;
/** log error of each value against the newest run issued before it (NaN: none) */
export function residuals(P) {
  const R = new Float32Array(P.n).fill(NaN);
  for (let i = 0; i < P.n; i++) for (let d = 0; d < LEADS; d++) { const v = P.B[i * LEADS + d]; if (v === v && runOf(P.T[i], d) + ISSUE_H * H < P.T[i]) { R[i] = Math.log(P.O[i] + 1) - Math.log(v + 1); break; } }
  return R;
}
/** steps the filters kst from row k0 over the values before time I -> the next row */
export function advance(P, R, kst, k0, I) { let k = k0; for (; k < P.n && P.T[k] < I; k++) if (R[k] === R[k]) kst[P.S[k]] = kfStep(kst[P.S[k]], R[k], P.T[k]); return k; }
export const biasAt = (kst, I) => Float64Array.from(kst, k => (k && I - k.t <= KF.maxGapH * H ? k.b : NaN));

// ---- gate
const blank = () => [0, 0, 0, 0, 0, 0, 0];   // n, sum obs, sum model, sum squared error, hit, miss, false alarm
const add = (a, o, v) => { a[0]++; a[1] += o; a[2] += v; a[3] += (v - o) ** 2; if (o > HIGH) a[v > HIGH ? 4 : 5]++; else if (v > HIGH) a[6]++; };
export function stat(s) { const [n, so, sm, se, h, m, f] = s, e = n ? (h + f) * (h + m) / n : 0, r = (x, k) => (Number.isFinite(x) ? +x.toFixed(k) : null);
  return { n, bias: r((sm - so) / n, 2), rmse: r(Math.sqrt(se / n), 3), high: h + m, pod: r(h / (h + m), 4), far: r(f / (h + f), 4), ets: r((h - e) / (h + m + f - e), 4) }; }
/** is a group better corrected? raw, cor: stat() */
export const passes = (raw, cor, g = GATE) => raw.n >= g.minN && cor.rmse < raw.rmse && (raw.high < g.minHigh || (cor.ets != null && cor.ets >= (raw.ets ?? -1)));
/** causal replay, one issue a day at ISSUE_H UTC: cb(issue, row, region, h, obs, raw, [the field at the station per variant]) */
export function replay(P, variants, cb, from = -Infinity) {
  const R = residuals(P), kst = new Array(P.st.length).fill(null); let k = 0, days = 0;
  for (let D = runOf(P.T[0], 0) + DAY; D + ISSUE_H * H < P.T[P.n - 1]; D += DAY) {
    const I = D + ISSUE_H * H; k = advance(P, R, kst, k, I); if (I - P.T[0] < 2 * DAY || I < from) continue;
    const b = biasAt(kst, I), cache = new Map(), f = variants.map(([p, loo]) => { let F = cache.get(p); if (!F) cache.set(p, F = sums(P.st, b, p)); return atStations(P.st, b, F, p, loo); }); days++;
    let i = 0, z = P.n; const t0 = I - 12 * H; while (i < z) { const m = (i + z) >> 1; if (P.T[m] <= t0) i = m + 1; else z = m; }
    for (; i < P.n; i++) { const h = (P.T[i] - I) / H; if (h > FADE.zeroH) break; const d = Math.floor((P.T[i] - 30 * 60e3 - D) / DAY), v = d >= 0 && d < LEADS ? P.B[i * LEADS + d] : NaN; if (v === v) cb(I, i, P.st[P.S[i]].reg, h, P.O[i], v, f.map(a => a[P.S[i]]), b); }
  }
  return days;
}
/** -> { days, world: {raw, cor}, regions: { name: {raw, cor, on} }, ok } */
export function judge(P, now, g = GATE) {
  const G = [...REG, 'World'].map(() => [blank(), blank()]), W = REG.length;
  const days = replay(P, [[FIELD, true]], (I, i, r, h, o, v, [f]) => { if (h <= 0 || h > 72) return; const c = correctV(v, f * fade(h)); for (const q of [r, W]) { add(G[q][0], o, v); add(G[q][1], o, c); } }, now - g.days * DAY);
  const row = ([a, b]) => ({ raw: stat(a), cor: stat(b) }), world = row(G[W]), regions = {}; REG.forEach((r, q) => { const x = row(G[q]); regions[r] = { ...x, on: passes(x.raw, x.cor, g) }; });
  return { built: now, days, high: HIGH, world, regions, ok: days >= g.minDays && passes(world.raw, world.cor, g) };
}

async function load(dir, from) {
  const stamp = new Date(from).toISOString().slice(0, 10).replace(/-/g, ''), files = (await fs.readdir(dir)).filter(f => /^pairs-\d{8}-\d{2}\.csv\.gz$/.test(f) && f.slice(6, 14) >= stamp).sort();
  if (!files.length) throw new Error('no pair logs'); const D = dropSuspects(await Promise.all(files.map(async f => zlib.gunzipSync(await fs.readFile(path.join(dir, f))).toString())), await loadPlaces());
  return readPairs(D.texts);
}
async function main() {
  const dir = process.argv[2], now = Date.now(), lp = path.join(DATA, 'latest.json'), gp = path.join(DATA, 'state', 'corr-gate.json'), t0 = Date.now(); let corr = null, err = null;
  if (process.argv.includes('--test')) return test(dir);
  try {
    // 8 days of logs hold the 7-day station check; the filters forget after a day or two
    let gate = JSON.parse(await fs.readFile(gp, 'utf8').catch(() => 'null'));
    const due = process.argv.includes('--gate') || !gate || now - gate.built > GATE.everyH * H, P = await load(dir, now - (due ? GATE.days + 3 : 8) * DAY);
    if (due) { gate = judge(P, now); await fs.mkdir(path.dirname(gp), { recursive: true }); await fs.writeFile(gp, JSON.stringify(gate));
      const f = x => `RMSE ${x.raw.rmse} -> ${x.cor.rmse}, caught ${x.raw.pod} -> ${x.cor.pod}, false-alarm ratio ${x.raw.far} -> ${x.cor.far}, ETS ${x.raw.ets} -> ${x.cor.ets}`;
      console.log(`correction: daily check over ${gate.days} days, places left out of the field, days 1-3: ${gate.ok ? 'passed' : 'FAILED'}: ${f(gate.world)}`);
      for (const [r, x] of Object.entries(gate.regions)) if (x.raw.n) console.log(`correction:   ${r}: ${x.on ? 'on' : 'OFF'} (n ${x.raw.n}, ${f(x)})`); }
    const on = REG.filter(r => gate.regions[r]?.on), last = P.T[P.n - 1];
    if (!gate.ok) warn('off: the daily check failed, the page shows the raw model');
    else if (now - last > 6 * H) warn(`off: the newest measured value is ${((now - last) / H).toFixed(0)} h old`);
    else {
      const R = residuals(P), kst = new Array(P.st.length).fill(null); advance(P, R, kst, 0, Infinity); const b = biasAt(kst, now); P.st.forEach((s, k) => { if (!on.includes(REG[s.reg])) b[k] = NaN; });
      const F = fieldOf(sums(P.st, b)), u = Uint8Array.from(F, enc), n = b.reduce((a, v) => a + (v === v), 0), z = zlib.deflateSync(u, { level: 9 });
      if (n < 1000) throw new Error(`only ${n} stations with a bias`);
      await fs.mkdir(path.join(DATA, 'corr'), { recursive: true }); await fs.writeFile(path.join(DATA, 'corr', 'b.bin'), z);
      const pick = x => ({ rmse: [x.raw.rmse, x.cor.rmse], pod: [x.raw.pod, x.cor.pod], far: [x.raw.far, x.cor.far], n: x.raw.n });
      corr = { at: last, built: now, file: 'corr/b.bin', enc: '(code - 127) / 40', fade: FADE, stations: n, off: REG.filter(r => !on.includes(r)), test: { days: gate.days, at: gate.built, high: HIGH, world: pick(gate.world), regions: Object.fromEntries(Object.entries(gate.regions).filter(([, x]) => x.raw.n >= GATE.minN).map(([r, x]) => [r, pick(x)])) } };
      const c = u.reduce((a, v) => a + (v !== 127), 0); console.log(`correction: ${n} stations in ${on.length} regions${corr.off.length ? ` (off: ${corr.off.join(', ')})` : ''}, newest value ${new Date(last).toISOString().slice(0, 16)}Z, ${(100 * c / u.length).toFixed(0)} % of the cells changed, field ${F.reduce((a, v) => Math.min(a, v), 0).toFixed(2)} to ${F.reduce((a, v) => Math.max(a, v), 0).toFixed(2)}, ${(z.length / 1e3).toFixed(0)} kB, ${((Date.now() - t0) / 1e3).toFixed(0)} s`);
    }
  } catch (e) { corr = null; err = e; }
  const L = JSON.parse(await fs.readFile(lp, 'utf8').catch(() => '{}'));
  if (err && L.corr && now - L.corr.at < KEEP_H * H) return warn(`not renewed, the last field stays (newest value ${new Date(L.corr.at).toISOString().slice(0, 16)}Z): ${err.message}`);
  if (err) warn(`off, the page shows the raw model: ${err.message}`);
  if (corr) L.corr = corr; else { delete L.corr; await fs.rm(path.join(DATA, 'corr'), { recursive: true, force: true }); }
  await fs.writeFile(lp, JSON.stringify(L));
}
/** prints the variants of the field on all logs: a place without a station (left out), at the station itself, by distance to the next one */
async function test(dir) {
  const P = await load(dir, 0), V = { cap500: { L: 100, near: 0, Ln: 20, rmax: 500, lambda: 0.5, bmax: 3 }, r300: { ...FIELD, near: 0 }, near3: { ...FIELD, near: 3 }, near10: FIELD }, names = Object.keys(V);
  const vs = names.flatMap(n => [[V[n], true], [V[n], false]]), lab = ['raw', ...names.flatMap(n => [n + ' left out', n + ' at station']), 'kalman'], A = new Map();
  const put = (k, o, a) => { let s = A.get(k); if (!s) A.set(k, s = lab.map(blank)); a.forEach((v, j) => add(s[j], o, v)); };
  const nd = P.st.map(() => Infinity), g = new Map(); P.st.forEach((s, i) => { const k = Math.floor(s.lat) + '_' + Math.floor(s.lon); if (!g.has(k)) g.set(k, []); g.get(k).push(i); });
  P.st.forEach((s, i) => { for (let y = -1; y <= 1; y++) for (let x = -2; x <= 2; x++) for (const j of g.get(Math.floor(s.lat) + y + '_' + (Math.floor(s.lon) + x)) || []) { if (j === i) continue; const d = kmBetween(s.lat, s.lon, P.st[j].lat, P.st[j].lon); if (d > 1 && d < nd[i]) nd[i] = d; } });
  replay(P, vs, (I, i, r, h, o, v, f, b) => { const q = fade(h), kb = b[P.S[i]], a = [v, ...f.map(x => correctV(v, x * q)), correctV(v, (kb === kb ? kb : 0) * q)], l = h <= 0 ? 'last 12 h' : h > 72 ? '73-84 h' : 'day ' + Math.ceil(h / 24);
    put(l, o, a); if (h > 0 && h <= 72) { put('days 1-3 ' + REG[r], o, a); const d = nd[P.S[i]]; put(`days 1-3 next station ${d < 25 ? '< 25' : d < 100 ? '25-100' : '> 100'} km`, o, a); if (d >= 100) put('  > 100 km ' + REG[r], o, a); } });
  for (const [k, s] of [...A].sort()) { console.log('-- ' + k); s.forEach((x, j) => { const y = stat(x); console.log(`${lab[j].padEnd(18)} n ${String(y.n).padStart(8)} bias ${y.bias} rmse ${y.rmse} caught ${y.pod} far ${y.far} ets ${y.ets}`); }); }
}
if (import.meta.url === `file://${process.argv[1]}`) main();
