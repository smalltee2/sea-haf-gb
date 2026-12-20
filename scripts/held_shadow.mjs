// Two-layer shadow test (scripts/held.mjs; owner requests, 14 Dec 2026): every hour, at the OpenAQ stations, the GEOS-FP forecast
// with Layer 1 (the speciated base: the run's four species groups re-weighted, weights from a leave-one-region-out test) and
// Layer 2 (species-aware HELD: the station innovations carried by a Eulerian kernel and along back-trajectories), logged beside
// the raw GEOS-FP and scored causally against the values that arrive later. Nothing is published and the page does not change:
// the raw model stays the forecast (CLAUDE.md rule 6) until these scores show a gain over weeks and the owner decides.
//
// Each run (issue time t0 = the whole UTC hour of the run):
//  1. Layer 1: the weights of data/held/species.json (refitted once a day from the logged rows below, the last 14 days; the
//     mode is anthro_floor, natural is fitted and reported beside it). While its leave-one-region-out test fails the weights
//     are [1, 1, 1, 1] and the base is the raw model. The species fractions are data/arch/<run>/sp.bin (scripts/geos_global.mjs);
//     without them there is no Layer 1 and fTrans is HELD's default.
//  2. innovations r = ln(obs + 2) - ln(base + 2) at the stations with a value in the last 3 h (data/st/), base = the newest
//     GEOS-FP run (data/arch/<run>/n*.bin) interpolated to the station and the time of its value (as scripts/pairs.mjs); r1 the
//     same against the Layer-1 base (only while Layer 1 is active);
//  3. for each of those stations and each lead (hourly 1..72 h, then every 3 h to 120 h; HELD's decays bring the adjustment
//     toward 0 over days 4-5) the HELD log adjustment: "op" with every station and "lso" with the station's own value left out
//     (leave-station-out: what the method adds where there is no station); and the same on the Layer-1 base ("uni_op",
//     "uni_lso", stored only while Layer 1 is active, else equal to op / lso). Winds and rain for the back-trajectories are the
//     ECMWF open-data maps the page already has (data/w/, no extra download);
//  4. writes data/held/shadow-<YYYYMMDD>-<HH>.json.gz (stations, run, Layer-1 weights, adjustments as signed bytes; kept 7 days);
//  5. scores every station value that arrived since the last run against each earlier snapshot for which it is a forecast
//     (1 h <= lead <= 120 h, made before the value existed): raw, base, op, lso, uni_op, uni_lso by region and lead day (1-5);
//     hourly pairs, and 24-h means (at least 18 hours) of the snapshots issued at 00 UTC. The day's sums go to
//     data/held/stats/held-<YYYYMMDD>.json (copied to the branch "history", folder held/, by the workflow; 35 days), and
//     data/held_score.json (not published) adds up all kept days, with the gate of rule 6 per lead day;
//  6. logs the Layer-1 training rows (obs, the newest run at the station, its species fractions; values at 00/06/12/18 UTC
//     only) to data/held/sprows-<YYYYMMDD>.json.gz (kept 21 days).
// Never fails the job (the workflow step has continue-on-error too).
// Run: node scripts/held_shadow.mjs   (HELD_NOW=<ms> sets the clock, for tests only)
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { readFileSync as require_ } from 'node:fs';
import { NGRID, decode, bilinear } from './grid.mjs';
import { weightsAt } from './pairs.mjs';
import { regionName } from './score.mjs';
import { HELD, logInnovation, buildSpatialIndex, backTrajectory, applyHeld, heldValue, newStats, addStats, mergeStats, finStats, gate,
  evaluateLoroSpecies, SPECIES } from './held.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..'), DATA = process.env.GB_DATA || path.join(ROOT, 'data');
export const KEEP_DAYS = 7, STAT_DAYS = 35, LEAD_DAYS = 5, CODE_SCALE = HELD.clamp / 127, MAX_OBS_AGE_H = 3, WIN_GRACE_H = 4;
export const ROW_DAYS = 21, FIT_DAYS = 14, FIT_MIN_DAYS = 3, FIT_EVERY_H = 20, ROW_HOURS = [0, 6, 12, 18], SPECIES_MODE = 'anthro_floor';
export const METHODS = ['raw', 'base', 'op', 'lso', 'uni_op', 'uni_lso'];
/** the leads of a snapshot: hourly 1..72 h, then every 3 h to 120 h */
export const LEADS = [...Array.from({ length: 72 }, (_, k) => k + 1), ...Array.from({ length: 16 }, (_, k) => 75 + 3 * k)];
const H_MS = 3600e3, UNIT = [1, 1, 1, 1];
const warn = m => { console.log('HELD shadow: ' + m); if (process.env.GITHUB_ACTIONS) console.log(`::warning title=HELD shadow::${m}`); };
const ymd = t => new Date(t).toISOString().slice(0, 10).replace(/-/g, '');
const stampOf = t => new Date(t).toISOString().slice(0, 13).replace(/[-T]/g, '').replace(/^(\d{8})(\d{2})$/, '$1-$2');
const isUnit = w => !w || w.every(v => v === 1);

// ---- model maps (the archive of scripts/geos_global.mjs), read lazily
export function archRun(dir) {
  const cache = new Map(); let times = null;
  return {
    async init() { times = JSON.parse(await fs.readFile(path.join(dir, 'times.json'), 'utf8').catch(() => 'null')); return times; },
    get times() { return times; },
    async map(k) { if (!cache.has(k)) cache.set(k, fs.readFile(path.join(dir, `n${String(k).padStart(2, '0')}.bin`)).then(b => zlib.inflateSync(b)).catch(() => null)); return cache.get(k); },
    /** model µg/m³ at (lat, lon) and time tc (ms), interpolated in time as pairs.mjs; null when not covered */
    async at(lat, lon, tc) { if (!times) return null; const ws = weightsAt(times, tc); if (!ws) return null; let v = 0;
      for (const [k, w] of ws) { const m = await this.map(k); const x = m && bilinear((j, i) => decode(m[j * NGRID.nx + i]), lat, lon); if (x == null) return null; v += w * x; }
      return v; },
    sp: undefined,   // the species field, loaded once by speciesOf()
  };
}
// ---- ECMWF 10-m wind and rain (data/w/<run>/, scripts/ecmwf_global.py), decoded lazily; times every 3 h
export function wxFields(dataDir, wx) {
  if (!wx || !wx.times || !wx.dir) return null; const G = wx.grid, maps = new Map(), T0 = wx.times[0], DT = wx.times[1] - wx.times[0];
  const load = (kind, k) => { const key = kind + k; if (!maps.has(key)) { let a = null;
    try { const u = zlib.inflateSync(require_(path.join(dataDir, wx.dir, `${kind}${String(k).padStart(2, '0')}.bin`)));
      a = new Float32Array(u.length); for (let q = 0; q < u.length; q++) a[q] = u[q] === 255 ? NaN : kind === 'r' ? (u[q] / 40) ** 2 : (u[q] - 127) / 2; } catch (e) { a = null; }
    maps.set(key, a); } return maps.get(key); };
  const bil = (a, lat, lon) => { const L = ((((lon + 180) % 360) + 360) % 360) - 180, fy = (lat - G.lat0) / G.dlat, fx = (L - G.lon0) / G.dlon;
    const j = Math.max(0, Math.min(G.ny - 2, Math.floor(fy))), wy = Math.min(1, Math.max(0, fy - j)), i = Math.floor(fx), wx = fx - i, i0 = ((i % G.nx) + G.nx) % G.nx, i1 = (i0 + 1) % G.nx;
    return (a[j * G.nx + i0] * (1 - wx) + a[j * G.nx + i1] * wx) * (1 - wy) + (a[(j + 1) * G.nx + i0] * (1 - wx) + a[(j + 1) * G.nx + i1] * wx) * wy; };
  const nT = wx.times.length;
  return {
    // linear in time between the 3-hourly maps; held at the first map before it (the run starts after t0 at most by its age)
    wind(lat, lon, t) { const h = Math.max(0, Math.min(nT - 1, (t - T0) / DT)), k = Math.min(nT - 2, Math.floor(h)), f = h - k;
      const u0 = load('u', k), u1 = load('u', k + 1), v0 = load('v', k), v1 = load('v', k + 1); if (!u0 || !u1 || !v0 || !v1) return null;
      const u = bil(u0, lat, lon) * (1 - f) + bil(u1, lat, lon) * f, v = bil(v0, lat, lon) * (1 - f) + bil(v1, lat, lon) * f;
      return Number.isFinite(u) && Number.isFinite(v) ? [u, v] : null; },
    // the mean rain rate of the 3 h that end at the step after t
    rain(lat, lon, t) { const k = Math.max(1, Math.min(nT - 1, Math.ceil((t - T0) / DT))), a = load('r', k); if (!a) return 0; const r = bil(a, lat, lon); return Number.isFinite(r) ? r : 0; },
  };
}

// ---- species fractions of a run (data/arch/<run>/sp.*): nearest 3-hourly map and nearest point; null without them
/** -> { frac(lat, lon, t) -> [carb, inorg, dust, salt] fractions of pm25 or null, ftrans(lat, lon, t), factor(lat, lon, t, w) } */
export function speciesField(meta, u) {
  if (!meta || !u) return null;
  const G = meta.grid, N = G.ny * G.nx, T = meta.times, gi = Object.fromEntries(meta.groups.map((g, k) => [g, k]));
  const frac = (lat, lon, t) => { let k = 0; for (let q = 1; q < T.length; q++) if (Math.abs(T[q] - t) < Math.abs(T[k] - t)) k = q;
    const j = Math.max(0, Math.min(G.ny - 1, Math.round((lat - G.lat0) / G.dlat))), L = ((((lon + 180) % 360) + 360) % 360) - 180, i = ((Math.round((L - G.lon0) / G.dlon) % G.nx) + G.nx) % G.nx;
    const o = k * 3 * N + j * G.nx + i, c = [u[o + gi.dust * N], u[o + gi.salt * N], u[o + gi.inorg * N]]; if (c.some(x => x === 255)) return null;
    const [d, s, n] = c.map(x => x / 254); return [Math.max(0, 1 - d - s - n), n, d, s]; };
  return {
    frac,
    // fTrans = (dust + sea salt + 0.5 × inorganic) / pm25 (held.mjs transportFraction on the fractions)
    ftrans(lat, lon, t) { const f = frac(lat, lon, t); return f ? Math.min(1, Math.max(0, f[2] + f[3] + HELD.so4Transport * f[1])) : null; },
    // the Layer-1 base over the raw model: Σ w_k f_k (1 without the fractions)
    factor(lat, lon, t, w) { if (isUnit(w)) return 1; const f = frac(lat, lon, t); return f ? f.reduce((s, x, k) => s + w[k] * x, 0) : 1; },
  };
}
async function speciesOf(R, dir) {
  if (R.sp !== undefined) return R.sp;
  const meta = JSON.parse(await fs.readFile(path.join(dir, 'sp.json'), 'utf8').catch(() => 'null'));
  const u = meta && await fs.readFile(path.join(dir, 'sp.bin')).then(b => zlib.inflateSync(b)).catch(() => null);
  return (R.sp = speciesField(meta, u));
}

// ---- snapshot file: adjustments as signed bytes, delta-coded along the lead (smooth, so they pack well)
export function packAdj(adj, leads) {   // adj: Float32Array [station][lead] -> base64
  const out = new Uint8Array(adj.length);
  for (let s = 0; s < adj.length / leads; s++) { let prev = 0; for (let l = 0; l < leads; l++) { const c = Math.max(-127, Math.min(127, Math.round(adj[s * leads + l] / CODE_SCALE))); out[s * leads + l] = (c - prev) & 255; prev = c; } }
  return Buffer.from(out).toString('base64');
}
export function unpackAdj(b64, leads) {
  const u = Buffer.from(b64, 'base64'), out = new Float32Array(u.length);
  for (let s = 0; s < u.length / leads; s++) { let c = 0; for (let l = 0; l < leads; l++) { c = (c + u[s * leads + l]) & 255; out[s * leads + l] = (c > 127 ? c - 256 : c) * CODE_SCALE; } }
  return out;
}

/** HELD log adjustments at the stations for the leads (default LEADS): { op, lso } and, when the points carry r1 (innovations
 *  against the Layer-1 base), { uniOp, uniLso } (Float32Array [station][lead]); with parts: true also { eulOp, lagOp } (one
 *  component alone, all stations; the hindcast's P3_Eul and P3_Lag). One back-trajectory per station and lead. */
export function shadowAdjust(points, t0, { wind, rain, ftrans, leads = LEADS, parts = false }) {
  const nl = leads.length, n = points.length, uni = points.some(p => p.r1 != null);
  const idx = buildSpatialIndex(points), idx1 = uni ? buildSpatialIndex(points.map(p => ({ ...p, r: p.r1 ?? p.r }))) : null;
  const op = new Float32Array(n * nl), lso = new Float32Array(n * nl), uniOp = uni ? new Float32Array(n * nl) : null, uniLso = uni ? new Float32Array(n * nl) : null;
  const eulOp = parts ? new Float32Array(n * nl) : null, lagOp = parts ? new Float32Array(n * nl) : null;
  const both = (I, lat, lon, sig, loc) => [I.query(lat, lon, sig).est, I.query(lat, lon, sig, { excludeLoc: loc }).est];
  for (let s = 0; s < n; s++) {
    const p = points[s], [eOp, eLso] = both(idx, p.lat, p.lon, HELD.sigmaEulKm, p.loc), [eOp1, eLso1] = uni ? both(idx1, p.lat, p.lon, HELD.sigmaEulKm, p.loc) : [0, 0];
    for (let q = 0; q < nl; q++) {
      const L = leads[q], tv = t0 + L * H_MS, tr = wind ? backTrajectory(p.lat, p.lon, tv, t0, wind, rain) : null;
      // no wind: the upwind point is the station itself
      const [lOp, lLso] = tr ? both(idx, tr.lat, tr.lon, HELD.sigmaLagKm, p.loc) : [eOp, eLso], rainMm = tr ? tr.rainMm : 0, fT = ftrans ? ftrans(p.lat, p.lon, tv) : null;
      op[s * nl + q] = applyHeld(1, { rEul: eOp, rLag: lOp, leadH: L, fTrans: fT, rainMm }).adj;
      lso[s * nl + q] = applyHeld(1, { rEul: eLso, rLag: lLso, leadH: L, fTrans: fT, rainMm }).adj;
      if (parts) { eulOp[s * nl + q] = applyHeld(1, { rEul: eOp, rLag: lOp, leadH: L, fTrans: fT, rainMm, mode: 'eul' }).adj;
        lagOp[s * nl + q] = applyHeld(1, { rEul: eOp, rLag: lOp, leadH: L, fTrans: fT, rainMm, mode: 'lag' }).adj; }
      if (uni) { const [lOp1, lLso1] = tr ? both(idx1, tr.lat, tr.lon, HELD.sigmaLagKm, p.loc) : [eOp1, eLso1];
        uniOp[s * nl + q] = applyHeld(1, { rEul: eOp1, rLag: lOp1, leadH: L, fTrans: fT, rainMm }).adj;
        uniLso[s * nl + q] = applyHeld(1, { rEul: eLso1, rLag: lLso1, leadH: L, fTrans: fT, rainMm }).adj; }
    }
  }
  return { op, lso, uniOp, uniLso, eulOp, lagOp };
}
/** the adjustment of station s at lead L (h) from an array over the snapshot's leads, linear between the nodes; null outside */
export function adjAt(a, s, leads, L) {
  const nl = leads.length; if (!(L >= leads[0] && L <= leads[nl - 1])) return null;
  let q = 0; while (q < nl - 1 && leads[q + 1] <= L) q++;
  if (q === nl - 1 || leads[q] === L) return a[s * nl + q];
  const f = (L - leads[q]) / (leads[q + 1] - leads[q]); return a[s * nl + q] * (1 - f) + a[s * nl + q + 1] * f;
}

// ---- the day's score sums: { day, hourly: { region: { leadDay: { method: stats } } }, daily: ... }
const cellOf = (S, part, reg, d, m) => ((((S[part] ??= {})[reg] ??= {})[d] ??= {})[m] ??= newStats());
function addPair(S, part, reg, d, vals, obs) { for (const R of [reg, 'World']) for (const m of METHODS) addStats(cellOf(S, part, R, d, m), obs, vals[m]); }

/** fresh values [lat, lon, v, minutes, id] scored against the snapshots -> adds to the day files and the windows.
 *  runOf(run) -> { at(lat, lon, tc), factor?(lat, lon, tc, w) } (factor: the Layer-1 base over raw; 1 without it) */
export async function scoreFresh(fresh, snaps, runOf, dayStats, win) {
  let pairs = 0;
  for (const [lat, lon, v, min, id] of fresh) {
    const tc = min * 60e3 - 30 * 60e3, reg = regionName(lat, lon);
    for (const sn of snaps) {
      const s = sn.at.get(id); if (s == null) continue; const L = (tc - sn.t0) / H_MS; if (!(L >= 1 && L <= HELD.maxLeadH)) continue;
      const R = runOf(sn.run); if (!R) continue; const raw = await R.at(lat, lon, tc); if (raw == null) continue;
      const ad = a => adjAt(a, s, sn.leads, L); if (ad(sn.op) == null) continue;
      const base = isUnit(sn.w) || !R.factor ? raw : raw * R.factor(lat, lon, tc, sn.w);
      const vals = { raw, base, op: heldValue(raw, ad(sn.op)), lso: heldValue(raw, ad(sn.lso)),
        uni_op: sn.uniOp ? heldValue(base, ad(sn.uniOp)) : heldValue(raw, ad(sn.op)), uni_lso: sn.uniLso ? heldValue(base, ad(sn.uniLso)) : heldValue(raw, ad(sn.lso)) };
      const d = Math.min(LEAD_DAYS, Math.ceil(L / 24)), day = ymd(tc); addPair(dayStats(day), 'hourly', reg, d, vals, v); pairs++;
      if (new Date(sn.t0).getUTCHours() === 0) { const k = `${id}|${sn.t0}|${d}`, w = win[k] ??= { reg, t0: sn.t0, d, n: 0, o: 0, ...Object.fromEntries(METHODS.map(m => [m, 0])) };
        w.n++; w.o += v; for (const m of METHODS) w[m] = (w[m] || 0) + vals[m]; }
    }
  }
  return pairs;
}
/** closes the 24-h windows that can get no more values: their means go to the day files */
export function closeWindows(win, now, dayStats) {
  let closed = 0;
  for (const [k, w] of Object.entries(win)) {
    if (now < w.t0 + (w.d * 24 + WIN_GRACE_H) * H_MS) continue; delete win[k];
    if (w.n < HELD.minHours || !METHODS.every(m => Number.isFinite(w[m]))) continue; closed++;
    const vals = Object.fromEntries(METHODS.map(m => [m, w[m] / w.n])); addPair(dayStats(ymd(w.t0 + (w.d - 1) * 24 * H_MS + H_MS)), 'daily', w.reg, w.d, vals, w.o / w.n);
  }
  return closed;
}
/** all day files -> the score summary with the gate per lead day (World and each region) */
export function summarize(days) {
  const T = { hourly: {}, daily: {} };
  for (const S of days) for (const part of ['hourly', 'daily']) for (const [R, ds] of Object.entries(S[part] || {})) for (const [d, ms] of Object.entries(ds)) for (const [m, st] of Object.entries(ms)) mergeStats(cellOf(T, part, R, d, m), st);
  const out = { hourly: {}, daily: {}, gate: {} };
  for (const part of ['hourly', 'daily']) for (const [R, ds] of Object.entries(T[part])) for (const [d, ms] of Object.entries(ds)) {
    const f = Object.fromEntries(Object.entries(ms).map(([m, s]) => [m, finStats(s)])); ((out[part][R] ??= {})[d] = f);
    ((out.gate[part] ??= {})[R] ??= {})[d] = Object.fromEntries(METHODS.filter(m => m !== 'raw' && f[m]).map(m => [m, gate(f[m], f.raw)]));
  }
  return out;
}

// ---- Layer-1 training rows: columns, one file a day
export const ROW_COLS = ['t', 'loc', 'reg', 'obs', 'raw', 'fc', 'fi', 'fd', 'fs'];
export function rowsToFit(files) {   // [{ cols, data: { col: [] } }] -> rows for evaluateLoroSpecies
  const out = [];
  for (const F of files) { const D = F.data, n = D.t.length;
    for (let q = 0; q < n; q++) { const raw = D.raw[q], f = [D.fc[q], D.fi[q], D.fd[q], D.fs[q]];
      out.push({ t: D.t[q] * H_MS, loc: D.loc[q], region: D.reg[q], obs: D.obs[q], comp: Object.fromEntries(SPECIES.map((k, i) => [k, raw * f[i]])) }); } }
  return out;
}
/** refits Layer 1 from the kept rows (both modes; the shadow test uses SPECIES_MODE) -> the species.json object */
export function fitLayer1(rows, now) {
  const res = {}; for (const mode of ['anthro_floor', 'natural']) { const e = evaluateLoroSpecies(rows, { mode, reg: 0.5 });
    res[mode] = { pass: e.pass, reason: e.reason, w: e.w, wFitted: e.wFitted, pooled: e.pooled, daily: e.daily, regions: Object.fromEntries(Object.entries(e.regions).map(([k, r]) => [k, { w: r.w, n: r.n, stations: r.stations, raw: r.raw, cand: r.cand }])) }; }
  return { fitted: now, rows: rows.length, mode: SPECIES_MODE, w: res[SPECIES_MODE].w, active: res[SPECIES_MODE].pass, species: SPECIES, ...res };
}

async function main() {
  const now = +process.env.HELD_NOW || Date.now(), t0 = Math.floor(now / H_MS) * H_MS, hd = path.join(DATA, 'held'), sd = path.join(hd, 'stats');
  await fs.mkdir(sd, { recursive: true });
  const L = JSON.parse(await fs.readFile(path.join(DATA, 'latest.json'), 'utf8').catch(() => '{}'));
  const stDir = path.join(DATA, 'st'), files = (await fs.readdir(stDir).catch(() => [])).filter(f => f.endsWith('.json'));
  if (!files.length) return warn('no station files');
  // a sixth element marks a station the station check finds suspect (scripts/stations.mjs, qc.mjs): left out of the innovations
  // and the scores, as in score.mjs (owner, 20 Dec 2026)
  const rows = []; let nSus = 0; for (const f of files) for (const r of JSON.parse(await fs.readFile(path.join(stDir, f), 'utf8'))) if (r.length > 5) nSus++; else rows.push(r);
  const runs = new Map();
  for (const r of await fs.readdir(path.join(DATA, 'arch')).catch(() => [])) { const R = archRun(path.join(DATA, 'arch', r)); if (await R.init()) runs.set(r, R); }
  const run = L.model?.run && runs.has(L.model.run) ? L.model.run : [...runs.keys()].sort().at(-1); if (!run) return warn('no model run in data/arch');
  for (const [r, R] of runs) { const sp = await speciesOf(R, path.join(DATA, 'arch', r)); R.factor = sp ? sp.factor : null; }
  const runOf = r => runs.get(r), R = runOf(run), SPF = R.sp, t1 = Date.now();

  // 1: Layer-1 weights (refitted once a day from the logged rows)
  const spP = path.join(hd, 'species.json'); let SW = JSON.parse(await fs.readFile(spP, 'utf8').catch(() => 'null'));
  const rowFiles = (await fs.readdir(hd).catch(() => [])).filter(f => /^sprows-\d{8}\.json\.gz$/.test(f)).sort();
  for (const f of rowFiles) if (f.slice(7, 15) < ymd(now - ROW_DAYS * 864e5)) await fs.rm(path.join(hd, f));
  const fitFiles = rowFiles.filter(f => f.slice(7, 15) >= ymd(now - FIT_DAYS * 864e5) && f.slice(7, 15) < ymd(now));   // whole days before today
  if (fitFiles.length >= FIT_MIN_DAYS && (!SW || now - SW.fitted > FIT_EVERY_H * H_MS)) {
    try { const tf = Date.now(), F = []; for (const f of fitFiles) F.push(JSON.parse(zlib.gunzipSync(await fs.readFile(path.join(hd, f))).toString()));
      SW = { ...fitLayer1(rowsToFit(F), now), days: fitFiles.map(f => f.slice(7, 15)) }; await fs.writeFile(spP, JSON.stringify(SW));
      console.log(`HELD shadow: Layer 1 refitted on ${SW.rows} rows (${fitFiles.length} days) in ${((Date.now() - tf) / 1e3).toFixed(0)} s: ` +
        ['anthro_floor', 'natural'].map(m => `${m} [${SW[m].wFitted.join(', ')}] ${SW[m].pass ? 'passes' : 'fails'} (${SW[m].reason}; LORO RMSE ${SW[m].pooled.raw?.rmse} -> ${SW[m].pooled.cand?.rmse})`).join('; '));
    } catch (e) { warn(`Layer 1 not refitted: ${e.message}`); }
  }
  const w = SW && SW.active && SPF ? SW.w : UNIT;

  // 2-4: innovations, the adjustments, the snapshot
  const pts = [];
  for (const [lat, lon, v, min, id] of rows) { const t = min * 60e3; if (now - t > MAX_OBS_AGE_H * H_MS) continue;
    const raw = await R.at(lat, lon, t - 30 * 60e3), r = logInnovation(v, raw); if (r == null) continue;
    pts.push({ lat, lon, r, r1: isUnit(w) ? null : logInnovation(v, raw * SPF.factor(lat, lon, t - 30 * 60e3, w)), loc: id }); }
  const wx = wxFields(DATA, L.wx), ftrans = SPF ? SPF.ftrans : null;
  const A = shadowAdjust(pts, t0, { wind: wx && wx.wind, rain: wx && wx.rain, ftrans }), nl = LEADS.length;
  const snap = { v: 2, t0, run, leads: LEADS, w, scale: CODE_SCALE, wx: L.wx?.dir || null, species: !!SPF, loc: pts.map(p => p.loc), lat: pts.map(p => p.lat), lon: pts.map(p => p.lon),
    op: packAdj(A.op, nl), lso: packAdj(A.lso, nl), ...(A.uniOp ? { uniOp: packAdj(A.uniOp, nl), uniLso: packAdj(A.uniLso, nl) } : {}) };
  const buf = zlib.gzipSync(JSON.stringify(snap)); await fs.writeFile(path.join(hd, `shadow-${stampOf(t0)}.json.gz`), buf);
  const meanAbs = a => (a.length ? a.reduce((s, x) => s + Math.abs(x), 0) / a.length : 0);
  const t2 = Date.now();

  // 5: scores of the values that arrived since the last run
  const seenP = path.join(hd, 'seen.json'), winP = path.join(hd, 'windows.json');
  const seen = JSON.parse(await fs.readFile(seenP, 'utf8').catch(() => '{}')), win = JSON.parse(await fs.readFile(winP, 'utf8').catch(() => '{}'));
  const fresh = rows.filter(r => !(seen[r[4]] >= r[3]));
  const snaps = [];
  for (const f of (await fs.readdir(hd)).filter(f => /^shadow-\d{8}-\d{2}\.json\.gz$/.test(f)).sort()) {
    const ts = Date.UTC(+f.slice(7, 11), +f.slice(11, 13) - 1, +f.slice(13, 15), +f.slice(16, 18));
    if (now - ts > KEEP_DAYS * 864e5) { await fs.rm(path.join(hd, f)); continue; }
    if (ts >= t0 || now - ts > (HELD.maxLeadH + MAX_OBS_AGE_H + 2) * H_MS) continue;   // this run's own snapshot cannot be scored yet
    try { const S = JSON.parse(zlib.gunzipSync(await fs.readFile(path.join(hd, f))).toString());
      // snapshots of version 1 (14 Dec 2026): hourly leads 1..72, no Layer 1
      const lv = Array.isArray(S.leads) ? S.leads : Array.from({ length: S.leads }, (_, k) => k + 1), n = lv.length;
      snaps.push({ t0: S.t0, run: S.run, leads: lv, w: S.w || UNIT, at: new Map(S.loc.map((l, k) => [l, k])), op: unpackAdj(S.op, n), lso: unpackAdj(S.lso, n),
        uniOp: S.uniOp ? unpackAdj(S.uniOp, n) : null, uniLso: S.uniLso ? unpackAdj(S.uniLso, n) : null }); }
    catch (e) { warn(`${f} not read: ${e.message}`); }
  }
  const dayCache = new Map(), touched = new Set();
  const dayStats = day => { touched.add(day); if (!dayCache.has(day)) dayCache.set(day, { day }); return dayCache.get(day); };
  for (const f of await fs.readdir(sd)) { const m = /^held-(\d{8})\.json$/.exec(f); if (!m) continue;
    if (m[1] < ymd(now - STAT_DAYS * 864e5)) { await fs.rm(path.join(sd, f)); continue; }
    dayCache.set(m[1], JSON.parse(await fs.readFile(path.join(sd, f), 'utf8'))); }
  const pairs = await scoreFresh(fresh, snaps, runOf, dayStats, win), closed = closeWindows(win, now, dayStats);

  // 6: Layer-1 training rows of the fresh values (the newest run at the station; 00/06/12/18 UTC values only)
  let nrow = 0;
  if (SPF) {
    const byDay = new Map(), r3 = x => Math.round(x * 1000) / 1000;
    for (const [lat, lon, v, min, id] of fresh) { const tc = min * 60e3 - 30 * 60e3; if (!ROW_HOURS.includes(new Date(min * 60e3).getUTCHours()) || !(v >= 0)) continue;
      const raw = await R.at(lat, lon, tc), f = raw != null && SPF.frac(lat, lon, tc); if (!f) continue; const day = ymd(tc);
      if (!byDay.has(day)) byDay.set(day, Object.fromEntries(ROW_COLS.map(c => [c, []]))); const D = byDay.get(day);
      D.t.push(Math.round(tc / H_MS)); D.loc.push(id); D.reg.push(regionName(lat, lon)); D.obs.push(Math.round(v * 10) / 10); D.raw.push(Math.round(raw * 10) / 10);
      D.fc.push(r3(f[0])); D.fi.push(r3(f[1])); D.fd.push(r3(f[2])); D.fs.push(r3(f[3])); nrow++; }
    for (const [day, D] of byDay) { const p = path.join(hd, `sprows-${day}.json.gz`);
      const old = await fs.readFile(p).then(b => JSON.parse(zlib.gunzipSync(b).toString())).catch(() => ({ cols: ROW_COLS, data: Object.fromEntries(ROW_COLS.map(c => [c, []])) }));
      for (const c of ROW_COLS) old.data[c].push(...D[c]); await fs.writeFile(p, zlib.gzipSync(JSON.stringify(old))); }
  }
  for (const r of fresh) seen[r[4]] = r[3];
  for (const id of Object.keys(seen)) if (now - seen[id] * 60e3 > 7 * 864e5) delete seen[id];
  for (const day of touched) await fs.writeFile(path.join(sd, `held-${day}.json`), JSON.stringify(dayCache.get(day)));
  await fs.writeFile(seenP, JSON.stringify(seen)); await fs.writeFile(winP, JSON.stringify(win));

  const days = [...dayCache.keys()].sort(), sum = summarize([...dayCache.values()]);
  const l1 = m => ({ pass: SW[m].pass, reason: SW[m].reason, wFitted: SW[m].wFitted, pooled: SW[m].pooled, daily: SW[m].daily });
  await fs.writeFile(path.join(DATA, 'held_score.json'), JSON.stringify({ built: now, from: days[0] || null, to: days.at(-1) || null, days: days.length,
    method: 'two-layer shadow test (scripts/held.mjs): raw = GEOS-FP as published; base = Layer 1 (speciated base, weights from the leave-one-region-out ' +
      'test, [1,1,1,1] while it fails); op / lso = HELD on raw with all stations / leaving the scored station out; uni_op / uni_lso = HELD on the Layer-1 base',
    high: HELD.high, leadDays: 'lead day d = leads (d-1)·24+1 … d·24 h from the hourly issue (days 4-5 every 3 h); daily = 24-h means of the 00 UTC issues',
    status: 'shadow only: not published',
    layer1: SW ? { fitted: SW.fitted, rows: SW.rows, days: SW.days, mode: SW.mode, active: SW.active, w: SW.w, anthro_floor: l1('anthro_floor'), natural: l1('natural') } : null, ...sum }));
  const W = d => sum.hourly.World?.[d], g = d => sum.gate.hourly?.World?.[d];
  console.log(`HELD shadow: issue ${new Date(t0).toISOString().slice(0, 13)}Z, run ${run}, ${pts.length} stations with innovations, ${nSus} suspect left out (mean |r| ${meanAbs(pts.map(p => p.r)).toFixed(2)}), ` +
    `wind ${wx ? L.wx.dir : 'none'}, species ${SPF ? 'from the run' : `none (fTrans ${HELD.fTransDefault})`}, Layer 1 ${isUnit(w) ? 'off' : `[${w.join(', ')}]`}; ` +
    `snapshot ${(buf.length / 1e3).toFixed(0)} kB (mean |adj| lead 1 ${meanAbs(Array.from({ length: pts.length }, (_, s) => A.op[s * nl])).toFixed(3)}), ${((t2 - t1) / 1e3).toFixed(0)} s; ` +
    `scored ${fresh.length} new values against ${snaps.length} snapshots: ${pairs} pairs, ${closed} daily windows closed; ${nrow} Layer-1 rows logged`);
  for (const d of ['1', '2', '3', '4', '5']) { const x = W(d); if (!x) continue;
    console.log(`  lead day ${d}, World hourly: n ${x.raw.n} RMSE raw ${x.raw.rmse} base ${x.base.rmse} op ${x.op.rmse} lso ${x.lso.rmse} uni_lso ${x.uni_lso.rmse}; ` +
      `hits ${x.raw.hit}/${x.op.hit}/${x.lso.hit}, FAR ${x.raw.far}/${x.op.far}/${x.lso.far}, CSI ${x.raw.csi}/${x.op.csi}/${x.lso.csi}; gate lso: ${g(d).lso.reason}`); }
}
if (import.meta.url === `file://${process.argv[1]}`) main().catch(e => warn(`failed: ${e.message}`));
