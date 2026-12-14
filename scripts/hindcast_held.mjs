// Hindcast of the two-layer method (scripts/held.mjs: Layer 1 the speciated base, Layer 2 species-aware HELD) on archived GEOS-FP
// forecasts and OpenAQ archive values: a standalone, offline test (owner requests, 14 Dec 2026). It never reads or writes data/;
// everything is cached in --work <dir>.
//
// Inputs (public, no key):
//   GEOS-FP 00 UTC 5-day forecast runs on the NASA NCCS OPeNDAP (the server keeps about the last 16 days): inst1_2d_hwl_Nx (pm25,
//   dusmass25, sssmass25, so4smass, hourly instantaneous), tavg1_2d_slv_Nx (u10m, v10m) and tavg1_2d_flx_Nx (prectot) in the box
//   asked for (winds and rain with a margin for the back-trajectories), every --stride grid point and every --step-h hours,
//   binary DAP2 answers of at most 10 steps each, retried;
//   OpenAQ archive on S3 (records/csv.gz/locationid=<id>/year=<y>/month=<m>/location-<id>-<YYYYMMDD>.csv.gz), the pm25 rows,
//   for stations in the box (by default the locations the live site lists, https://sea-haf-gb.pages.dev/st/).
// For each run: the issue time t0 = run 00 UTC + --issue-h (default 6 h, about when the run is out), the innovations of the
// station values of the 3 h before t0, and the forecasts of lead days 1–5 from t0 (HELD's adjustment decays toward 0 over days
// 4–5 and stops at 120 h):
//   M0           raw GEOS-FP pm25
//   P1_Nat       Layer 1, natural mode (carbon and inorganic fixed at 1, dust and sea salt 0.25–1)
//   P1_Floor     Layer 1, anthro_floor mode (carbon and inorganic 1–1.75, dust and sea salt 0.25–1)
//   P3_Eul       HELD on raw, the Eulerian kernel alone (all stations)
//   P3_Lag       HELD on raw, the back-trajectory component alone (all stations)
//   P3_HELD      HELD on raw, blended (all stations: the scored station's own value is in it)
//   P3_HELD_LSO  HELD on raw, leaving the scored station out (what the method adds where there is no station)
//   Uni_Nat      HELD leaving the station out on the P1_Nat base (the two layers together)
//   Uni_Floor    HELD leaving the station out on the P1_Floor base
// Layer 1 is fitted only on the lead-day-1 station-hours of the earlier runs and used only while its leave-one-region-out test on
// them passes (named regions; 10° boxes when fewer than two named regions have 3 stations); else its weights are [1, 1, 1, 1].
// Scored on the station-hours of the 5 days (hourly, and 24-h means of each lead-day window with at least 18 h), by lead day and
// region, with bias, RMSE, hits, FAR and CSI, against M0 with the gate of CLAUDE.md rule 6. Causal: each forecast uses only
// values before its issue time and fits only on earlier runs. The full report goes to <work>/report.json.
// Run: node scripts/hindcast_held.mjs --work <dir> [--from YYYYMMDD] [--to YYYYMMDD] [--bbox S,W,N,E | --global] [--max-stations N]
//        [--stride 1] [--step-h 1] [--issue-h 6] [--par 6] [--locs file.json ([[lat, lon, id], ...])]
//   --global: the whole map (60° S–75° N), every second grid point (0.5° × 0.625°), every 3 h, 2000 stations unless given.
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { parseDods, gradsMs } from './geos_global.mjs';
import { regionName } from './score.mjs';
import { logInnovation, heldValue, components, applySpeciesWeights, evaluateLoroSpecies, scorePredictions, gate } from './held.mjs';
import { shadowAdjust, adjAt, LEADS } from './held_shadow.mjs';

const H_MS = 3600e3, OPD = 'https://opendap.nccs.nasa.gov/dods/GEOS-5/fp/0.25_deg/fcast', S3 = 'https://openaq-data-archive.s3.amazonaws.com';
const NAT = { lat0: -90, dlat: 0.25, lon0: -180, dlon: 0.3125 }, CHUNK = 10, LEAD_DAYS = 5, MARGIN = 6, UNIT = [1, 1, 1, 1], MAX_LEAD = LEADS.at(-1);
export const METHODS = ['M0', 'P1_Nat', 'P1_Floor', 'P3_Eul', 'P3_Lag', 'P3_HELD', 'P3_HELD_LSO', 'Uni_Nat', 'Uni_Floor'];
const COLL = { hwl: ['inst1_2d_hwl_Nx', ['pm25', 'dusmass25', 'sssmass25', 'so4smass']], slv: ['tavg1_2d_slv_Nx', ['u10m', 'v10m']], flx: ['tavg1_2d_flx_Nx', ['prectot']] };
const log = m => console.log('hindcast: ' + m);

export function parseArgs(argv) {
  const a = { work: null, from: null, to: null, bbox: [-11, 92, 28, 141], maxStations: null, stride: null, stepH: null, issueH: 6, par: 6, locs: null, global: false };
  for (let k = 0; k < argv.length; k++) { const v = argv[k + 1];
    if (argv[k] === '--global') { a.global = true; continue; }
    if (argv[k] === '--work') a.work = v; else if (argv[k] === '--from') a.from = v; else if (argv[k] === '--to') a.to = v;
    else if (argv[k] === '--bbox') a.bbox = v.split(',').map(Number); else if (argv[k] === '--max-stations') a.maxStations = +v;
    else if (argv[k] === '--stride') a.stride = +v; else if (argv[k] === '--step-h') a.stepH = +v;
    else if (argv[k] === '--issue-h') a.issueH = +v; else if (argv[k] === '--par') a.par = +v; else if (argv[k] === '--locs') a.locs = v; else continue; k++; }
  if (!a.work) throw new Error('usage: node scripts/hindcast_held.mjs --work <dir> [--from YYYYMMDD] [--to YYYYMMDD] [--bbox S,W,N,E | --global] [--max-stations N] [--stride K] [--step-h H] [--issue-h H]');
  if (a.global) a.bbox = [-60, -180, 75, 180];
  a.stride ??= a.global ? 2 : 1; a.stepH ??= a.global ? 3 : 1; a.maxStations ??= a.global ? 2000 : 400;
  if (a.bbox.length !== 4 || a.bbox.some(x => !Number.isFinite(x))) throw new Error('--bbox S,W,N,E');
  if (!(a.stride >= 1 && Number.isInteger(a.stride)) || !(a.stepH >= 1 && Number.isInteger(a.stepH))) throw new Error('--stride and --step-h are whole numbers >= 1');
  return a;
}
async function get(url, { binary = false, tries = 3, timeoutS = 300, ok404 = false } = {}) {
  for (let i = 0; ; i++) {
    try { const r = await fetch(url, { signal: AbortSignal.timeout(timeoutS * 1e3), headers: { 'User-Agent': 'sea-haf-gb hindcast' } });
      if (ok404 && (r.status === 404 || r.status === 403)) return null;
      if (!r.ok) throw new Error(`HTTP ${r.status}`); const b = Buffer.from(await r.arrayBuffer());
      if (!binary) return b.toString('utf8');
      if (/GrADS Data Server - error|^Error \{/m.test(b.subarray(0, 2000).toString('latin1'))) throw new Error(b.subarray(0, 300).toString('latin1').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' '));
      return b; }
    catch (e) { if (i >= tries - 1) throw e; await new Promise(r => setTimeout(r, 8e3 * (i + 1))); }
  }
}
async function pool(items, n, fn) { let k = 0; const out = new Array(items.length); await Promise.all(Array.from({ length: n }, async () => { while (k < items.length) { const q = k++; out[q] = await fn(items[q], q); } })); return out; }
const ymd = t => new Date(t).toISOString().slice(0, 10).replace(/-/g, '');
const dayMs = d => Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8));
const inBox = (lat, lon, b, m = 0) => lat >= b[0] - m && lat <= b[2] + m && lon >= b[1] - m && lon <= b[3] + m;

// ---- GEOS-FP fields of one run in a box: { lat0, lon0, dlat, dlon, ny, nx, nt, t0 (ms of step 0), dt, data: Float32Array [t][j][i] }
export const boxIndex = (b, m = 0, stride = 1) => { const j0 = Math.max(0, Math.floor((b[0] - m - NAT.lat0) / NAT.dlat)), i0 = Math.max(0, Math.floor((b[1] - m - NAT.lon0) / NAT.dlon));
  let j1 = Math.min(720, Math.ceil((b[2] + m - NAT.lat0) / NAT.dlat)), i1 = Math.min(1151, Math.ceil((b[3] + m - NAT.lon0) / NAT.dlon));
  j1 = j0 + Math.floor((j1 - j0) / stride) * stride; i1 = i0 + Math.floor((i1 - i0) / stride) * stride;   // the last point on the stride
  return { j0, j1, i0, i1, ny: (j1 - j0) / stride + 1, nx: (i1 - i0) / stride + 1 }; };
/** time of step 0 from a GrADS axis with steps dt apart: the most common (value - k dt), to the half hour (the axis has a wrong value now and then) */
export function axisStart(axis, dt = H_MS) {
  const c = new Map(); for (let k = 0; k < axis.length; k++) { const t = Math.round((gradsMs(axis[k]) - k * dt) / 1800e3) * 1800e3; c.set(t, (c.get(t) || 0) + 1); }
  return [...c].sort((a, b) => b[1] - a[1])[0][0];
}
/** DAP request ranges of nSteps output steps, every step-th model step, in chunks of at most CHUNK: [[first, last] model indices] */
export const chunkRanges = (nSteps, step = 1, chunk = CHUNK) => { const out = []; for (let a = 0; a < nSteps; a += chunk) out.push([a * step, (Math.min(nSteps, a + chunk) - 1) * step]); return out; };
async function field(work, run, coll, v, nSteps, b, margin, a) {
  const tag = `${b.join('_')}_m${margin}_s${a.stride}_t${a.stepH}`, f = path.join(work, 'geos', run, `${v}-${tag}.f32.gz`), mf = f.replace('.f32.gz', '.json');
  const meta = JSON.parse(await fs.readFile(mf, 'utf8').catch(() => 'null'));
  if (meta && meta.nt >= nSteps) return { ...meta, data: new Float32Array(zlib.gunzipSync(await fs.readFile(f)).buffer.slice(0)) };
  const { j0, j1, i0, i1, ny, nx } = boxIndex(b, margin, a.stride), s = a.stride;
  const parts = await pool(chunkRanges(nSteps, a.stepH), a.par, async ([p, e]) => {
    const P = parseDods(await get(`${OPD}/${coll}/${coll}.${run}_00.dods?${v}[${p}:${a.stepH}:${e}][${j0}:${s}:${j1}][${i0}:${s}:${i1}]`, { binary: true }), v);
    if (P.ny !== ny || P.nx !== nx) throw new Error(`${v}: answer ${P.ny} × ${P.nx}, wanted ${ny} × ${nx}`); return P; });
  const data = new Float32Array(nSteps * ny * nx); let p = 0, axis = [];
  for (const P of parts) { data.set(P.data, p); p += P.data.length; axis = axis.concat(P.time); }
  const dt = a.stepH * H_MS, out = { lat0: NAT.lat0 + j0 * NAT.dlat, lon0: NAT.lon0 + i0 * NAT.dlon, dlat: NAT.dlat * s, dlon: NAT.dlon * s, ny, nx, nt: nSteps, t0: axisStart(axis, dt), dt };
  await fs.mkdir(path.dirname(f), { recursive: true }); await fs.writeFile(f, zlib.gzipSync(Buffer.from(data.buffer))); await fs.writeFile(mf, JSON.stringify(out));
  return { ...out, data };
}
/** bilinear in space, linear in time; scale applied; null outside or missing */
export function sampler(F, scale = 1) {
  const n = F.ny * F.nx, dlat = F.dlat ?? NAT.dlat, dlon = F.dlon ?? NAT.dlon;
  const sp = (k, lat, lon) => { const fy = (lat - F.lat0) / dlat, fx = (lon - F.lon0) / dlon, j = Math.floor(fy), i = Math.floor(fx);
    if (j < 0 || i < 0 || j >= F.ny - 1 || i >= F.nx - 1) return NaN; const wy = fy - j, wx = fx - i, o = k * n + j * F.nx + i;
    return (F.data[o] * (1 - wx) + F.data[o + 1] * wx) * (1 - wy) + (F.data[o + F.nx] * (1 - wx) + F.data[o + F.nx + 1] * wx) * wy; };
  return (lat, lon, t) => { const h = (t - F.t0) / F.dt; if (h < 0 || h > F.nt - 1) return null; const k = Math.min(F.nt - 2, Math.floor(h)), f = h - k;
    const v = sp(k, lat, lon) * (1 - f) + sp(k + 1, lat, lon) * f; return Number.isFinite(v) ? v * scale : null; };
}

// ---- stations and their values
async function stations(a) {
  if (a.locs) return JSON.parse(await fs.readFile(a.locs, 'utf8')).filter(([lat, lon]) => inBox(lat, lon, a.bbox)).slice(0, a.maxStations);
  const L = JSON.parse(await get('https://sea-haf-gb.pages.dev/latest.json')), all = [];
  for (const r of L.stations.regions) { const [ry, rx] = r.split('_').map(Number), la = -90 + 30 * ry, lo = -180 + 30 * rx;
    if (la > a.bbox[2] || la + 30 < a.bbox[0] || lo > a.bbox[3] || lo + 30 < a.bbox[1]) continue;
    for (const [lat, lon, , , id] of JSON.parse(await get(`https://sea-haf-gb.pages.dev/st/${r}.json`))) if (inBox(lat, lon, a.bbox)) all.push([lat, lon, id]); }
  return sampleStations(all, a.maxStations);
}
/** a spread-out sample: sorted by a hash of the id, so the same stations come back each time */
export function sampleStations(all, n) { const h = id => (Number(id) * 2654435761) % 4294967296; return all.slice().sort((p, q) => h(p[2]) - h(q[2])).slice(0, n); }
/** OpenAQ archive CSV text -> [[t end of hour ms, µg/m³], ...] of the pm25 rows */
export function parseArchive(txt) {
  const out = [], lines = txt.split(/\r?\n/), head = (lines[0] || '').replace(/"/g, '').split(','), it = head.indexOf('datetime'), ip = head.indexOf('parameter'), iv = head.indexOf('value');
  if (it < 0 || ip < 0 || iv < 0) return out;
  for (const line of lines.slice(1)) { if (!line) continue; const c = line.split(',').map(x => x.replace(/^"|"$/g, ''));
    if (c[ip] !== 'pm25') continue; const t = Date.parse(c[it]), v = +c[iv]; if (Number.isFinite(t) && Number.isFinite(v) && v >= 0 && v <= 1000) out.push([t, v]); }
  return out;
}
async function obsOf(work, id, day) {
  const f = path.join(work, 'obs', String(id), `${day}.json`), c = await fs.readFile(f, 'utf8').catch(() => null); if (c) return JSON.parse(c);
  const y = day.slice(0, 4), m = day.slice(4, 6), txt = await get(`${S3}/records/csv.gz/locationid=${id}/year=${y}/month=${m}/location-${id}-${day}.csv.gz`, { binary: true, ok404: true }).catch(() => null);
  const rows = txt ? parseArchive(zlib.gunzipSync(txt).toString()) : [];
  // a missing file is kept as empty only once the archive should have it (it lags a few days)
  if (txt || Date.now() - dayMs(day) > 8 * 864e5) { await fs.mkdir(path.dirname(f), { recursive: true }); await fs.writeFile(f, JSON.stringify(rows)); }
  return rows;
}

/** the region labels of the Layer-1 test: named regions when at least two have 3 stations, else 10° boxes */
export function loroRegions(rows) {
  const st = new Map(); for (const r of rows) { if (!st.has(r.regN)) st.set(r.regN, new Set()); st.get(r.regN).add(r.loc); }
  const named = [...st.values()].filter(s => s.size >= 3).length >= 2;
  return { kind: named ? 'named regions' : '10° boxes', rows: rows.map(r => ({ ...r, region: named ? r.regN : r.regB })) };
}
/** Layer 1 for one run from the earlier runs' rows: { nat, floor } each { pass, reason, w, wFitted, pooled, daily } */
export function fitBoth(train) {
  if (!train.length) { const none = { pass: false, reason: 'no earlier runs yet', w: UNIT }; return { nat: none, floor: none, regions: null }; }
  const { kind, rows } = loroRegions(train), f = mode => { const e = evaluateLoroSpecies(rows, { mode, reg: 0.5 }); return { pass: e.pass, reason: e.reason, w: e.w, wFitted: e.wFitted, pooled: e.pooled, daily: e.daily }; };
  return { nat: f('natural'), floor: f('anthro_floor'), regions: kind };
}
/** the nine forecasts of one station-hour: raw, its species groups c, the Layer-1 weights, the adjustments (null: none) */
export function predictions(raw, c, wNat, wFloor, adj) {
  const sum = c ? c.carb + c.inorg + c.dust + c.salt : 0, k = w => (c && sum > 0 ? applySpeciesWeights(c, w) / sum : 1), bN = raw * k(wNat), bF = raw * k(wFloor), hv = heldValue;
  return { M0: raw, P1_Nat: bN, P1_Floor: bF, P3_Eul: hv(raw, adj.eul), P3_Lag: hv(raw, adj.lag), P3_HELD: hv(raw, adj.op), P3_HELD_LSO: hv(raw, adj.lso),
    Uni_Nat: hv(bN, adj.uniNat ?? adj.lso), Uni_Floor: hv(bF, adj.uniFloor ?? adj.lso) };
}

async function main() {
  const a = parseArgs(process.argv.slice(2)); await fs.mkdir(a.work, { recursive: true });
  const listing = await get(`${OPD}/inst1_2d_hwl_Nx/`, { timeoutS: 180 }), runs = [...new Set([...listing.matchAll(/inst1_2d_hwl_Nx\.(\d{8})_00\b/g)].map(m => m[1]))].sort()
    .filter(r => (!a.from || r >= a.from) && (!a.to || r <= a.to));
  if (!runs.length) throw new Error('no 00 UTC runs in the range');
  const st = await stations(a);
  log(`${runs.length} runs ${runs[0]}–${runs.at(-1)}, ${st.length} stations in ${a.bbox.join(',')}, grid every ${a.stride} point(s), every ${a.stepH} h, issue at 00 UTC + ${a.issueH} h`);
  const days = new Set(); for (const r of runs) for (let d = -1; d <= LEAD_DAYS + 1; d++) days.add(ymd(dayMs(r) + d * 864e5));
  const obs = new Map(); let nObs = 0;
  await pool(st.flatMap(s => [...days].map(d => [s, d])), a.par * 3, async ([s, d]) => { const rows = await obsOf(a.work, s[2], d); if (!obs.has(s[2])) obs.set(s[2], new Map()); for (const [t, v] of rows) obs.get(s[2]).set(t, v); nObs += rows.length; });
  log(`${nObs} archive values read`);
  const allRows = [], train = [], fits = [], margin = a.global ? 0 : MARGIN;
  for (const run of runs) {
    const r0 = dayMs(run), t0 = r0 + a.issueH * H_MS, tEnd = t0 + LEAD_DAYS * 24 * H_MS;
    // the hwl steps start up to 2 h before 00 UTC: enough steps to reach the end, at step-h hours apart
    const nHwl = Math.ceil((tEnd - r0 + 3 * H_MS) / (a.stepH * H_MS)) + 2, nWx = Math.ceil((t0 + MAX_LEAD * H_MS - r0 + 3 * H_MS) / (a.stepH * H_MS)) + 2;
    let F;
    try {
      F = {}; for (const v of COLL.hwl[1]) F[v] = await field(a.work, run, COLL.hwl[0], v, nHwl, a.bbox, a.global ? 0 : 0.5, a);
      for (const v of COLL.slv[1]) F[v] = await field(a.work, run, COLL.slv[0], v, nWx, a.bbox, margin, a);
      F.prectot = await field(a.work, run, COLL.flx[0], 'prectot', nWx, a.bbox, margin, a);
    } catch (e) { log(`run ${run} skipped: ${e.message}`); continue; }
    const pm = sampler(F.pm25, 1e9), du = sampler(F.dusmass25, 1e9), ss = sampler(F.sssmass25, 1e9), so = sampler(F.so4smass, 1e9);
    const U = sampler(F.u10m), V = sampler(F.v10m), P = sampler(F.prectot, 3600);
    const wind = (lat, lon, t) => { const u = U(lat, lon, t), v = V(lat, lon, t); return u == null || v == null ? null : [u, v]; }, rain = (lat, lon, t) => P(lat, lon, t) || 0;
    const comp = (lat, lon, t) => { const p = pm(lat, lon, t); return p == null ? null : components({ pm25: p, dusmass25: du(lat, lon, t), sssmass25: ss(lat, lon, t), so4smass: so(lat, lon, t) }); };
    const ftrans = (lat, lon, t) => { const c = comp(lat, lon, t), s = c && c.carb + c.inorg + c.dust + c.salt; return s > 0 ? Math.min(1, (c.dust + c.salt + 0.5 * c.inorg) / s) : null; };
    // Layer 1: fitted on the earlier runs only, used while its leave-one-region-out test passes
    const fb = fitBoth(train), wN = fb.nat.w, wF = fb.floor.w; fits.push({ run, n: train.length, regions: fb.regions, natural: fb.nat, anthro_floor: fb.floor });
    // innovations at t0: the newest value of each station in the 3 h before t0, against raw and against each Layer-1 base
    const pts = [];
    for (const [lat, lon, id] of st) { const m = obs.get(id); if (!m) continue; let best = null;
      for (const [t, v] of m) if (t <= t0 && t > t0 - 3 * H_MS && (!best || t > best[0])) best = [t, v]; if (!best) continue;
      const tc = best[0] - 1800e3, raw = pm(lat, lon, tc); if (raw == null) continue; const pr = predictions(raw, comp(lat, lon, tc), wN, wF, {});
      const r = logInnovation(best[1], raw); if (r == null) continue;
      pts.push({ lat, lon, r, loc: id, rNat: logInnovation(best[1], pr.P1_Nat), rFloor: logInnovation(best[1], pr.P1_Floor) }); }
    const opt = { wind, rain, ftrans, leads: LEADS }, isU = w => w.every(x => x === 1);
    const A = shadowAdjust(isU(wN) ? pts : pts.map(p => ({ ...p, r1: p.rNat })), t0, { ...opt, parts: true });
    const B = isU(wF) ? null : shadowAdjust(pts.map(p => ({ ...p, r1: p.rFloor })), t0, opt);
    const ia = new Map(pts.map((p, k) => [p.loc, k]));
    let nr = 0;
    for (const [lat, lon, id] of st) {
      const m = obs.get(id); if (!m || !ia.has(id)) continue; const regN = regionName(lat, lon), regB = `${Math.floor(lat / 10)}_${Math.floor(lon / 10)}`, s = ia.get(id);
      for (const [t, v] of m) { const tc = t - 1800e3, L = (tc - t0) / H_MS; if (!(L >= 1 && tc <= tEnd)) continue;
        const raw = pm(lat, lon, tc); if (raw == null) continue; const c = comp(lat, lon, tc), d = Math.min(LEAD_DAYS, Math.ceil(L / 24));
        const at = arr => (arr ? adjAt(arr, s, LEADS, L) ?? 0 : null);
        const pred = predictions(raw, c, wN, wF, { eul: at(A.eulOp), lag: at(A.lagOp), op: at(A.op), lso: at(A.lso), uniNat: at(A.uniOp && A.uniLso), uniFloor: B ? at(B.uniLso) : null });
        allRows.push({ loc: id, t: tc, obs: v, pred, region: regN, lead: d, day: `${run}|${d}` }); nr++;
        // the lead-day-1 station-hours of this run train Layer 1 of the later runs
        if (d === 1 && c) train.push({ obs: v, comp: c, regN, regB, loc: id, t: tc }); }
    }
    const show = x => (x.pass ? `[${x.w.join(', ')}]` : `off (${x.reason})`);
    log(`run ${run}: ${pts.length} stations with innovations at ${new Date(t0).toISOString().slice(0, 13)}Z, ${nr} station-hours scored; Layer 1 natural ${show(fb.nat)}, anthro_floor ${show(fb.floor)}`);
  }
  const S = scorePredictions(allRows), gates = {};
  for (const part of ['hourly', 'daily']) for (const [d, regs] of Object.entries(S[part])) for (const [R, ms] of Object.entries(regs))
    ((gates[part] ??= {})[R] ??= {})[d] = Object.fromEntries(METHODS.slice(1).map(m => [m, gate(ms[m], ms.M0)]));
  const out = { built: Date.now(), args: { ...a, work: undefined }, methods: METHODS, runs, stations: st.length, rows: allRows.length, high: 35.4,
    note: 'causal hindcast; Layer 1 fitted on earlier runs only (lead day 1), [1,1,1,1] while its leave-one-region-out test fails; HELD adjustment to 120 h', fits, ...S, gate: gates };
  await fs.writeFile(path.join(a.work, 'report.json'), JSON.stringify(out, null, 1));
  for (const part of ['hourly', 'daily']) { log(`${part}, World (bias / RMSE / hits / FAR / CSI):`);
    for (const d of Object.keys(S[part]).sort()) { const x = S[part][d].World; if (!x) continue;
      log(`  lead day ${d}: n ${x.M0.n}`); for (const m of METHODS) log(`    ${m.padEnd(12)} ${x[m].bias} / ${x[m].rmse} / ${x[m].hit} / ${x[m].far} / ${x[m].csi}${m === 'M0' ? '' : `   gate: ${gates[part].World[d][m].reason}`}`); } }
  log(`report: ${path.join(a.work, 'report.json')}`);
}
if (import.meta.url === `file://${process.argv[1]}`) main().catch(e => { console.log(`hindcast: failed: ${e.message}`); process.exitCode = 1; });
