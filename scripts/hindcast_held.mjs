// Hindcast of the species-aware HELD (scripts/held.mjs) on archived GEOS-FP forecasts and OpenAQ archive values: a standalone,
// offline test (owner request, 14 Dec 2026). It never reads or writes data/; everything is cached in --work <dir>.
//
// Inputs (public, no key):
//   GEOS-FP 00 UTC forecast runs on the NASA NCCS OPeNDAP (the server keeps about the last 16 days): inst1_2d_hwl_Nx (pm25,
//   dusmass25, sssmass25, so4smass, hourly instantaneous), tavg1_2d_slv_Nx (u10m, v10m, hourly means) and tavg1_2d_flx_Nx
//   (prectot), native 0.25° × 0.3125° in the box asked for (winds and rain with a margin for the back-trajectories), binary
//   DAP2 answers of at most 14 steps each;
//   OpenAQ archive on S3 (records/csv.gz/locationid=<id>/year=<y>/month=<m>/location-<id>-<YYYYMMDD>.csv.gz), the pm25 rows,
//   for stations in the box (by default the locations the live site lists, https://sea-haf-gb.pages.dev/st/).
// Test, for each run: the issue time t0 = run 00 UTC + --issue-h (default 6 h, about when the run is out), the innovations of
// the station values of the 3 h before t0, and the forecasts of lead days 1–5 from t0 (HELD to 72 h, the base after):
//   raw       GEOS-FP pm25
//   op, lso   HELD on raw with every station, and leaving the scored station out
//   spec      the speciated base Σ w_k c_k (dust, sea salt, 1.375 SO4, the rest), w fitted only on the station-hours of the
//             earlier runs and used only when its leave-one-region-out test on them passes (else spec = raw);
//   spec_lso  HELD (leaving the station out) on the speciated base
// scored on the station-hours of the following 5 days (hourly, and 24-h means of each lead-day window with at least 18 h),
// by lead day and region, against the raw model with the gate of CLAUDE.md rule 6. Causal: each forecast uses only values
// before its issue time and fits only on earlier runs.
// Run: node scripts/hindcast_held.mjs --work <dir> [--from YYYYMMDD] [--to YYYYMMDD] [--bbox S,W,N,E] [--max-stations 400]
//        [--issue-h 6] [--par 6] [--locs file.json ([[lat, lon, id], ...])]
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { parseDods, gradsMs } from './geos_global.mjs';
import { regionName } from './score.mjs';
import { HELD, logInnovation, heldValue, components, speciatedValue, evaluateLoroSpecies, scorePredictions, gate, SPECIES } from './held.mjs';
import { shadowAdjust } from './held_shadow.mjs';

const H_MS = 3600e3, OPD = 'https://opendap.nccs.nasa.gov/dods/GEOS-5/fp/0.25_deg/fcast', S3 = 'https://openaq-data-archive.s3.amazonaws.com';
const NAT = { lat0: -90, dlat: 0.25, lon0: -180, dlon: 0.3125 }, CHUNK = 14, LEAD_DAYS = 5, MARGIN = 6;
export const METHODS = ['raw', 'op', 'lso', 'spec', 'spec_lso'];
const COLL = { hwl: ['inst1_2d_hwl_Nx', ['pm25', 'dusmass25', 'sssmass25', 'so4smass']], slv: ['tavg1_2d_slv_Nx', ['u10m', 'v10m']], flx: ['tavg1_2d_flx_Nx', ['prectot']] };
const log = m => console.log('hindcast: ' + m);

export function parseArgs(argv) {
  const a = { work: null, from: null, to: null, bbox: [-11, 92, 28, 141], maxStations: 400, issueH: 6, par: 6, locs: null };
  for (let k = 0; k < argv.length; k++) { const v = argv[k + 1];
    if (argv[k] === '--work') a.work = v; else if (argv[k] === '--from') a.from = v; else if (argv[k] === '--to') a.to = v;
    else if (argv[k] === '--bbox') a.bbox = v.split(',').map(Number); else if (argv[k] === '--max-stations') a.maxStations = +v;
    else if (argv[k] === '--issue-h') a.issueH = +v; else if (argv[k] === '--par') a.par = +v; else if (argv[k] === '--locs') a.locs = v; else continue; k++; }
  if (!a.work) throw new Error('usage: node scripts/hindcast_held.mjs --work <dir> [--from YYYYMMDD] [--to YYYYMMDD] [--bbox S,W,N,E] [--max-stations N] [--issue-h H]');
  if (a.bbox.length !== 4 || a.bbox.some(x => !Number.isFinite(x))) throw new Error('--bbox S,W,N,E');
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

// ---- GEOS-FP fields of one run in a box: { lat0, lon0, ny, nx, nt, t0 (ms of step 0), dt, data: Float32Array [t][j][i] }
export const boxIndex = (b, m = 0) => ({ j0: Math.max(0, Math.floor((b[0] - m - NAT.lat0) / NAT.dlat)), j1: Math.min(720, Math.ceil((b[2] + m - NAT.lat0) / NAT.dlat)),
  i0: Math.max(0, Math.floor((b[1] - m - NAT.lon0) / NAT.dlon)), i1: Math.min(1151, Math.ceil((b[3] + m - NAT.lon0) / NAT.dlon)) });
/** time of step 0 from a GrADS axis: the most common (value - k h), to the half hour (the axis has a wrong value now and then) */
export function axisStart(axis) {
  const c = new Map(); for (let k = 0; k < axis.length; k++) { const t = Math.round((gradsMs(axis[k]) - k * H_MS) / 1800e3) * 1800e3; c.set(t, (c.get(t) || 0) + 1); }
  return [...c].sort((a, b) => b[1] - a[1])[0][0];
}
async function field(work, run, coll, v, nSteps, b, margin, par) {
  const f = path.join(work, 'geos', run, `${v}.f32.gz`), mf = f.replace('.f32.gz', '.json');
  const meta = JSON.parse(await fs.readFile(mf, 'utf8').catch(() => 'null'));
  if (meta && meta.nt >= nSteps) return { ...meta, data: new Float32Array(zlib.gunzipSync(await fs.readFile(f)).buffer.slice(0)) };
  const { j0, j1, i0, i1 } = boxIndex(b, margin), chunks = []; for (let a = 0; a < nSteps; a += CHUNK) chunks.push([a, Math.min(nSteps, a + CHUNK) - 1]);
  const parts = await pool(chunks, par, async ([a, e]) => parseDods(await get(`${OPD}/${coll}/${coll}.${run}_00.dods?${v}[${a}:${e}][${j0}:${j1}][${i0}:${i1}]`, { binary: true }), v));
  const ny = j1 - j0 + 1, nx = i1 - i0 + 1, data = new Float32Array(nSteps * ny * nx); let p = 0, axis = [];
  for (const P of parts) { data.set(P.data, p); p += P.data.length; axis = axis.concat(P.time); }
  const out = { lat0: NAT.lat0 + j0 * NAT.dlat, lon0: NAT.lon0 + i0 * NAT.dlon, ny, nx, nt: nSteps, t0: axisStart(axis), dt: H_MS };
  await fs.mkdir(path.dirname(f), { recursive: true }); await fs.writeFile(f, zlib.gzipSync(Buffer.from(data.buffer))); await fs.writeFile(mf, JSON.stringify(out));
  return { ...out, data };
}
/** bilinear in space, linear in time; scale applied; null outside or missing */
export function sampler(F, scale = 1) {
  const n = F.ny * F.nx;
  const sp = (k, lat, lon) => { const fy = (lat - F.lat0) / NAT.dlat, fx = (lon - F.lon0) / NAT.dlon, j = Math.floor(fy), i = Math.floor(fx);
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
  // a spread-out sample: sorted by a hash of the id, so the same stations come back each time
  const h = id => { let x = Number(id) * 2654435761 % 4294967296; return x; };
  return all.sort((p, q) => h(p[2]) - h(q[2])).slice(0, a.maxStations);
}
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

async function main() {
  const a = parseArgs(process.argv.slice(2)); await fs.mkdir(a.work, { recursive: true });
  const listing = await get(`${OPD}/inst1_2d_hwl_Nx/`, { timeoutS: 180 }), runs = [...new Set([...listing.matchAll(/inst1_2d_hwl_Nx\.(\d{8})_00\b/g)].map(m => m[1]))].sort()
    .filter(r => (!a.from || r >= a.from) && (!a.to || r <= a.to));
  if (!runs.length) throw new Error('no 00 UTC runs in the range');
  const st = await stations(a); log(`${runs.length} runs ${runs[0]}–${runs.at(-1)}, ${st.length} stations in ${a.bbox.join(',')}, issue at 00 UTC + ${a.issueH} h`);
  const days = new Set(); for (const r of runs) for (let d = -1; d <= LEAD_DAYS + 1; d++) days.add(ymd(dayMs(r) + d * 864e5));
  const obs = new Map(); let nObs = 0;
  await pool(st.flatMap(s => [...days].map(d => [s, d])), a.par * 3, async ([s, d]) => { const rows = await obsOf(a.work, s[2], d); if (!obs.has(s[2])) obs.set(s[2], new Map()); for (const [t, v] of rows) obs.get(s[2]).set(t, v); nObs += rows.length; });
  log(`${nObs} archive values read`);
  const allRows = [], train = [], fits = [];
  for (const run of runs) {
    const r0 = dayMs(run), t0 = r0 + a.issueH * H_MS, tEnd = t0 + LEAD_DAYS * 24 * H_MS, needHwl = Math.ceil((tEnd - r0) / H_MS) + 3, needWx = Math.ceil((t0 + HELD.maxLeadH * H_MS - r0) / H_MS) + 3;
    let F;
    try {
      F = {}; for (const v of COLL.hwl[1]) F[v] = await field(a.work, run, COLL.hwl[0], v, needHwl, a.bbox, 0.5, a.par);
      for (const v of COLL.slv[1]) F[v] = await field(a.work, run, COLL.slv[0], v, needWx, a.bbox, MARGIN, a.par);
      F.prectot = await field(a.work, run, COLL.flx[0], 'prectot', needWx, a.bbox, MARGIN, a.par);
    } catch (e) { log(`run ${run} skipped: ${e.message}`); continue; }
    const pm = sampler(F.pm25, 1e9), du = sampler(F.dusmass25, 1e9), ss = sampler(F.sssmass25, 1e9), so = sampler(F.so4smass, 1e9);
    const U = sampler(F.u10m), V = sampler(F.v10m), P = sampler(F.prectot, 3600);
    const wind = (lat, lon, t) => { const u = U(lat, lon, t), v = V(lat, lon, t); return u == null || v == null ? null : [u, v]; }, rain = (lat, lon, t) => P(lat, lon, t) || 0;
    const ftrans = (lat, lon, t) => { const p = pm(lat, lon, t); return p > 0 ? Math.min(1, Math.max(0, ((du(lat, lon, t) || 0) + (ss(lat, lon, t) || 0) + 0.5 * 1.375 * (so(lat, lon, t) || 0)) / p)) : null; };
    const comp = (lat, lon, t) => { const p = pm(lat, lon, t); return p == null ? null : components({ pm25: p, dusmass25: du(lat, lon, t), sssmass25: ss(lat, lon, t), so4smass: so(lat, lon, t) }); };
    // the speciated base: fitted on the earlier runs only, used when its leave-one-region-out test passes
    const loro = train.length ? evaluateLoroSpecies(train) : { pass: false, reason: 'no earlier runs yet', w: null };
    const w = loro.pass ? loro.w : null; fits.push({ run, n: train.length, pass: loro.pass, reason: loro.reason, w: loro.w });
    // innovations at t0: the newest value of each station in the 3 h before t0
    const ptsRaw = [], ptsSpec = [];
    for (const [lat, lon, id] of st) { const m = obs.get(id); if (!m) continue; let best = null;
      for (const [t, v] of m) if (t <= t0 && t > t0 - 3 * H_MS && (!best || t > best[0])) best = [t, v]; if (!best) continue;
      const c = comp(lat, lon, best[0] - 1800e3); if (!c) continue; const b0 = SPECIES.reduce((s, k) => s + c[k], 0), b1 = w ? speciatedValue(c, w) : b0;
      const r = logInnovation(best[1], b0), rs = logInnovation(best[1], b1); if (r != null) ptsRaw.push({ lat, lon, r, loc: id }); if (rs != null) ptsSpec.push({ lat, lon, r: rs, loc: id }); }
    const A = shadowAdjust(ptsRaw, t0, { wind, rain, ftrans }), B = shadowAdjust(ptsSpec, t0, { wind, rain, ftrans }), Lh = HELD.maxLeadH;
    const ia = new Map(ptsRaw.map((p, k) => [p.loc, k])), ib = new Map(ptsSpec.map((p, k) => [p.loc, k]));
    const adjAt = (arr, s, L) => { if (s == null || L > Lh) return 0; const l0 = Math.floor(L), f = L - l0, x = arr[s * Lh + l0 - 1]; return f > 0 && l0 < Lh ? x * (1 - f) + arr[s * Lh + l0] * f : x; };
    let nr = 0;
    for (const [lat, lon, id] of st) {
      const m = obs.get(id); if (!m || !ia.has(id)) continue; const reg = regionName(lat, lon);
      for (const [t, v] of m) { const tc = t - 1800e3, L = (tc - t0) / H_MS; if (!(L >= 1 && tc <= tEnd)) continue;
        const c = comp(lat, lon, tc); if (!c) continue; const raw = SPECIES.reduce((s, k) => s + c[k], 0), spec = w ? speciatedValue(c, w) : raw, d = Math.min(LEAD_DAYS, Math.ceil(L / 24));
        const sa = ia.get(id), sb = ib.get(id), hv = heldValue;
        const pred = { raw, op: hv(raw, adjAt(A.op, sa, L)), lso: hv(raw, adjAt(A.lso, sa, L)), spec, spec_lso: hv(spec, adjAt(B.lso, sb, L)) };
        allRows.push({ loc: id, t: tc, obs: v, pred, region: reg, lead: d, day: `${run}|${d}` }); nr++;
        // the station-hours of this run train the speciated base of the later runs (regions for its test: 10° boxes)
        train.push({ obs: v, sp: c, region: `${Math.floor(lat / 10)}_${Math.floor(lon / 10)}`, loc: id, t: tc }); }
    }
    log(`run ${run}: ${ptsRaw.length} stations with innovations at ${new Date(t0).toISOString().slice(0, 13)}Z, ${nr} station-hours scored; speciated base ${w ? 'used ' + JSON.stringify(w) : 'not used (' + loro.reason + ')'}`);
  }
  const S = scorePredictions(allRows), gates = {};
  for (const part of ['hourly', 'daily']) for (const [d, regs] of Object.entries(S[part])) for (const [R, ms] of Object.entries(regs))
    ((gates[part] ??= {})[R] ??= {})[d] = Object.fromEntries(METHODS.slice(1).map(m => [m, gate(ms[m], ms.raw)]));
  const out = { built: Date.now(), args: { ...a, work: undefined }, runs, stations: st.length, rows: allRows.length, fits, ...S, gate: gates };
  await fs.writeFile(path.join(a.work, 'report.json'), JSON.stringify(out, null, 1));
  for (const part of ['hourly', 'daily']) { log(`${part}, World (RMSE / hits / FAR / CSI):`);
    for (const d of Object.keys(S[part]).sort()) { const x = S[part][d].World; if (!x) continue;
      log(`  lead day ${d}: n ${x.raw.n}  ` + METHODS.map(m => `${m} ${x[m].rmse}/${x[m].hit}/${x[m].far}/${x[m].csi}`).join('  ') + `  | gate lso: ${gates[part].World[d].lso.reason}`); } }
  log(`report: ${path.join(a.work, 'report.json')}`);
}
if (import.meta.url === `file://${process.argv[1]}`) main().catch(e => { console.log(`hindcast: failed: ${e.message}`); process.exitCode = 1; });
