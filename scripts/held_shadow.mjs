// HELD shadow test (scripts/held.mjs; owner request, 14 Dec 2026): every hour, the species-aware HELD forecast at the OpenAQ
// stations, logged beside the raw GEOS-FP and scored causally against the values that arrive later. Nothing is published and
// the page does not change: the raw model stays the forecast (CLAUDE.md rule 6) until these scores show a gain over weeks and
// the owner decides.
//
// Each run (issue time t0 = the whole UTC hour of the run):
//  1. innovations r = ln(obs + 2) - ln(base + 2) at the stations with a value in the last 3 h (data/st/), base = the newest GEOS-FP
//     run (data/arch/<run>/n*.bin) interpolated to the station and the time of its value (as scripts/pairs.mjs);
//  2. for each of those stations and each lead L = 1..72 h, the log adjustment of HELD, twice: "op" with every station and "lso"
//     with the station's own value left out (leave-station-out: what the method adds where there is no station). Winds and
//     rain for the back-trajectories are the ECMWF open-data maps the page already has (data/w/, no extra download); fTrans
//     the GEOS-FP dust, sea salt and sulphate of the run (data/arch/<run>/ftrans.bin, scripts/geos_global.mjs), 0.35 without it;
//  3. writes data/held/shadow-<YYYYMMDD>-<HH>.json.gz (stations, run, adjustments as signed bytes; kept 7 days);
//  4. scores every station value that arrived since the last run against each earlier snapshot for which it is a forecast
//     (1 h <= lead <= 72 h, made before the value existed): raw, op and lso, by region and lead day (1-3); hourly pairs, and
//     24-h means (UTC day, at least 18 hours) of the snapshots issued at 00 UTC. The day's sums go to
//     data/held/stats/held-<YYYYMMDD>.json (copied to the branch "history", folder held/, by the workflow; 35 days), and
//     data/held_score.json (not published) adds up all kept days, with the gate of rule 6 per lead day.
// Never fails the job (the workflow step has continue-on-error too).
// Run: node scripts/held_shadow.mjs   (HELD_NOW=<ms> sets the clock, for tests only)
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { NGRID, decode, bilinear } from './grid.mjs';
import { weightsAt } from './pairs.mjs';
import { regionName } from './score.mjs';
import { HELD, logInnovation, buildSpatialIndex, backTrajectory, applyHeld, heldValue, newStats, addStats, mergeStats, finStats, gate } from './held.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..'), DATA = process.env.GB_DATA || path.join(ROOT, 'data');
export const KEEP_DAYS = 7, STAT_DAYS = 35, LEAD_DAYS = 3, CODE_SCALE = HELD.clamp / 127, MAX_OBS_AGE_H = 3, WIN_GRACE_H = 4;
export const METHODS = ['raw', 'op', 'lso'];
const H_MS = 3600e3;
const warn = m => { console.log('HELD shadow: ' + m); if (process.env.GITHUB_ACTIONS) console.log(`::warning title=HELD shadow::${m}`); };
const ymd = t => new Date(t).toISOString().slice(0, 10).replace(/-/g, '');
const stampOf = t => new Date(t).toISOString().slice(0, 13).replace(/[-T]/g, '').replace(/^(\d{8})(\d{2})$/, '$1-$2');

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
import { readFileSync as require_ } from 'node:fs';
// ---- fTrans of the run (data/arch/<run>/ftrans.*), nearest 3-hourly map and nearest point; null without it
export async function ftransField(dir) {
  const meta = JSON.parse(await fs.readFile(path.join(dir, 'ftrans.json'), 'utf8').catch(() => 'null')); if (!meta) return null;
  const u = await fs.readFile(path.join(dir, 'ftrans.bin')).then(b => zlib.inflateSync(b)).catch(() => null); if (!u) return null;
  const G = meta.grid, n = G.ny * G.nx, T = meta.times;
  return (lat, lon, t) => { let k = 0; for (let q = 1; q < T.length; q++) if (Math.abs(T[q] - t) < Math.abs(T[k] - t)) k = q;
    const j = Math.max(0, Math.min(G.ny - 1, Math.round((lat - G.lat0) / G.dlat))), L = ((((lon + 180) % 360) + 360) % 360) - 180, i = ((Math.round((L - G.lon0) / G.dlon) % G.nx) + G.nx) % G.nx;
    const c = u[k * n + j * G.nx + i]; return c === 255 ? null : c / 254; };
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

/** HELD log adjustments at the stations for leads 1..maxLeadH: { op, lso } (Float32Array [station][lead]) */
export function shadowAdjust(points, t0, { wind, rain, ftrans }) {
  const leads = HELD.maxLeadH, idx = buildSpatialIndex(points), n = points.length, op = new Float32Array(n * leads), lso = new Float32Array(n * leads);
  for (let s = 0; s < n; s++) {
    const p = points[s], eOp = idx.query(p.lat, p.lon, HELD.sigmaEulKm).est, eLso = idx.query(p.lat, p.lon, HELD.sigmaEulKm, { excludeLoc: p.loc }).est;
    for (let L = 1; L <= leads; L++) {
      const tv = t0 + L * H_MS, tr = wind ? backTrajectory(p.lat, p.lon, tv, t0, wind, rain) : null;
      let lOp = eOp, lLso = eLso, rainMm = 0;   // no wind: the upwind point is the station itself
      if (tr) { lOp = idx.query(tr.lat, tr.lon, HELD.sigmaLagKm).est; lLso = idx.query(tr.lat, tr.lon, HELD.sigmaLagKm, { excludeLoc: p.loc }).est; rainMm = tr.rainMm; }
      const fT = ftrans ? ftrans(p.lat, p.lon, tv) : null;
      op[s * leads + L - 1] = applyHeld(1, { rEul: eOp, rLag: lOp, leadH: L, fTrans: fT, rainMm }).adj;
      lso[s * leads + L - 1] = applyHeld(1, { rEul: eLso, rLag: lLso, leadH: L, fTrans: fT, rainMm }).adj;
    }
  }
  return { op, lso };
}

// ---- the day's score sums: { day, hourly: { region: { leadDay: { method: stats } } }, daily: ... }
const cellOf = (S, part, reg, d, m) => ((((S[part] ??= {})[reg] ??= {})[d] ??= {})[m] ??= newStats());
function addPair(S, part, reg, d, vals, obs) { for (const R of [reg, 'World']) for (const m of METHODS) addStats(cellOf(S, part, R, d, m), obs, vals[m]); }

/** fresh values [lat, lon, v, minutes, id] scored against the snapshots -> adds to the day files and the windows */
export async function scoreFresh(fresh, snaps, runOf, dayStats, win) {
  let pairs = 0;
  for (const [lat, lon, v, min, id] of fresh) {
    const tc = min * 60e3 - 30 * 60e3, reg = regionName(lat, lon);
    for (const sn of snaps) {
      const s = sn.at.get(id); if (s == null) continue; const L = (tc - sn.t0) / H_MS; if (!(L >= 1 && L <= HELD.maxLeadH)) continue;
      const R = runOf(sn.run); if (!R) continue; const base = await R.at(lat, lon, tc); if (base == null) continue;
      const l0 = Math.floor(L), f = L - l0, ad = a => { const x = a[s * sn.leads + l0 - 1]; return f > 0 && l0 < sn.leads ? x * (1 - f) + a[s * sn.leads + l0] * f : x; };
      const vals = { raw: base, op: heldValue(base, ad(sn.op)), lso: heldValue(base, ad(sn.lso)) }, d = Math.min(LEAD_DAYS, Math.ceil(L / 24));
      const day = ymd(tc); addPair(dayStats(day), 'hourly', reg, d, vals, v); pairs++;
      if (new Date(sn.t0).getUTCHours() === 0) { const k = `${id}|${sn.t0}|${d}`, w = win[k] ??= { reg, t0: sn.t0, d, n: 0, o: 0, raw: 0, op: 0, lso: 0 };
        w.n++; w.o += v; for (const m of METHODS) w[m] += vals[m]; }
    }
  }
  return pairs;
}
/** closes the 24-h windows that can get no more values: their means go to the day files */
export function closeWindows(win, now, dayStats) {
  let closed = 0;
  for (const [k, w] of Object.entries(win)) {
    if (now < w.t0 + (w.d * 24 + WIN_GRACE_H) * H_MS) continue; delete win[k];
    if (w.n < HELD.minHours) continue; closed++;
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
    ((out.gate[part] ??= {})[R] ??= {})[d] = { op: gate(f.op, f.raw), lso: gate(f.lso, f.raw) };
  }
  return out;
}

async function main() {
  const now = +process.env.HELD_NOW || Date.now(), t0 = Math.floor(now / H_MS) * H_MS, hd = path.join(DATA, 'held'), sd = path.join(hd, 'stats');
  await fs.mkdir(sd, { recursive: true });
  const L = JSON.parse(await fs.readFile(path.join(DATA, 'latest.json'), 'utf8').catch(() => '{}'));
  const stDir = path.join(DATA, 'st'), files = (await fs.readdir(stDir).catch(() => [])).filter(f => f.endsWith('.json'));
  if (!files.length) return warn('no station files');
  const rows = []; for (const f of files) rows.push(...JSON.parse(await fs.readFile(path.join(stDir, f), 'utf8')));
  const runs = new Map(), runOf = r => runs.get(r);
  for (const r of await fs.readdir(path.join(DATA, 'arch')).catch(() => [])) { const R = archRun(path.join(DATA, 'arch', r)); if (await R.init()) runs.set(r, R); }
  const run = L.model?.run && runs.has(L.model.run) ? L.model.run : [...runs.keys()].sort().at(-1); if (!run) return warn('no model run in data/arch');
  const R = runOf(run), t1 = Date.now();

  // 1-3: innovations, the adjustments, the snapshot
  const pts = [];
  for (const [lat, lon, v, min, id] of rows) { const t = min * 60e3; if (now - t > MAX_OBS_AGE_H * H_MS) continue;
    const base = await R.at(lat, lon, t - 30 * 60e3), r = logInnovation(v, base); if (r != null) pts.push({ lat, lon, r, loc: id }); }
  const wx = wxFields(DATA, L.wx), ftrans = await ftransField(path.join(DATA, 'arch', run));
  const { op, lso } = shadowAdjust(pts, t0, { wind: wx && wx.wind, rain: wx && wx.rain, ftrans });
  const snap = { v: 1, t0, run, leads: HELD.maxLeadH, scale: CODE_SCALE, wx: L.wx?.dir || null, ftrans: !!ftrans, loc: pts.map(p => p.loc), lat: pts.map(p => p.lat), lon: pts.map(p => p.lon),
    op: packAdj(op, HELD.maxLeadH), lso: packAdj(lso, HELD.maxLeadH) };
  const buf = zlib.gzipSync(JSON.stringify(snap)); await fs.writeFile(path.join(hd, `shadow-${stampOf(t0)}.json.gz`), buf);
  const meanAbs = a => (a.length ? a.reduce((s, x) => s + Math.abs(x), 0) / a.length : 0);
  const t2 = Date.now();

  // 4: scores of the values that arrived since the last run
  const seenP = path.join(hd, 'seen.json'), winP = path.join(hd, 'windows.json');
  const seen = JSON.parse(await fs.readFile(seenP, 'utf8').catch(() => '{}')), win = JSON.parse(await fs.readFile(winP, 'utf8').catch(() => '{}'));
  const fresh = rows.filter(r => !(seen[r[4]] >= r[3]));
  const snaps = [];
  for (const f of (await fs.readdir(hd)).filter(f => /^shadow-\d{8}-\d{2}\.json\.gz$/.test(f)).sort()) {
    const ts = Date.UTC(+f.slice(7, 11), +f.slice(11, 13) - 1, +f.slice(13, 15), +f.slice(16, 18));
    if (now - ts > KEEP_DAYS * 864e5) { await fs.rm(path.join(hd, f)); continue; }
    if (ts >= t0 || now - ts > (HELD.maxLeadH + MAX_OBS_AGE_H + 2) * H_MS) continue;   // this run's own snapshot cannot be scored yet
    try { const S = JSON.parse(zlib.gunzipSync(await fs.readFile(path.join(hd, f))).toString());
      snaps.push({ t0: S.t0, run: S.run, leads: S.leads, at: new Map(S.loc.map((l, k) => [l, k])), op: unpackAdj(S.op, S.leads), lso: unpackAdj(S.lso, S.leads) }); }
    catch (e) { warn(`${f} not read: ${e.message}`); }
  }
  const dayCache = new Map(), touched = new Set();
  const dayStats = day => { touched.add(day); if (!dayCache.has(day)) dayCache.set(day, { day }); return dayCache.get(day); };
  for (const f of await fs.readdir(sd)) { const m = /^held-(\d{8})\.json$/.exec(f); if (!m) continue;
    if (m[1] < ymd(now - STAT_DAYS * 864e5)) { await fs.rm(path.join(sd, f)); continue; }
    dayCache.set(m[1], JSON.parse(await fs.readFile(path.join(sd, f), 'utf8'))); }
  const pairs = await scoreFresh(fresh, snaps, runOf, dayStats, win), closed = closeWindows(win, now, dayStats);
  for (const r of fresh) seen[r[4]] = r[3];
  for (const id of Object.keys(seen)) if (now - seen[id] * 60e3 > 7 * 864e5) delete seen[id];
  for (const day of touched) await fs.writeFile(path.join(sd, `held-${day}.json`), JSON.stringify(dayCache.get(day)));
  await fs.writeFile(seenP, JSON.stringify(seen)); await fs.writeFile(winP, JSON.stringify(win));

  const days = [...dayCache.keys()].sort(), sum = summarize([...dayCache.values()]);
  await fs.writeFile(path.join(DATA, 'held_score.json'), JSON.stringify({ built: now, from: days[0] || null, to: days.at(-1) || null, days: days.length,
    method: 'species-aware HELD (scripts/held.mjs), shadow test; raw = GEOS-FP as published, op = HELD with all stations, lso = HELD leaving the scored station out',
    high: HELD.high, leadDays: 'lead day d = leads (d-1)·24+1 … d·24 h from the hourly issue; daily = 24-h means of the 00 UTC issues', status: 'shadow only: not published', ...sum }));
  const W = d => sum.hourly.World?.[d], g = d => sum.gate.hourly?.World?.[d];
  console.log(`HELD shadow: issue ${new Date(t0).toISOString().slice(0, 13)}Z, run ${run}, ${pts.length} stations with innovations (mean |r| ${meanAbs(pts.map(p => p.r)).toFixed(2)}), ` +
    `wind ${wx ? L.wx.dir : 'none'}, fTrans ${ftrans ? 'from the run' : 'default 0.35'}; snapshot ${(buf.length / 1e3).toFixed(0)} kB (mean |adj| lead 1 ${meanAbs(Array.from({ length: pts.length }, (_, s) => op[s * HELD.maxLeadH])).toFixed(3)}), ` +
    `${((t2 - t1) / 1e3).toFixed(0)} s; scored ${fresh.length} new values against ${snaps.length} snapshots: ${pairs} pairs, ${closed} daily windows closed`);
  for (const d of ['1', '2', '3']) { const w = W(d); if (!w) continue;
    console.log(`  lead day ${d}, World hourly: n ${w.raw.n} RMSE raw ${w.raw.rmse} op ${w.op.rmse} lso ${w.lso.rmse}; hits ${w.raw.hit}/${w.op.hit}/${w.lso.hit}, FAR ${w.raw.far}/${w.op.far}/${w.lso.far}; gate lso: ${g(d).lso.reason}`); }
}
if (import.meta.url === `file://${process.argv[1]}`) main().catch(e => warn(`failed: ${e.message}`));
