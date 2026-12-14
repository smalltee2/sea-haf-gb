// Species-aware HELD (hybrid Eulerian-Lagrangian residual decomposition): a post-processing of the GEOS-FP PM2.5 forecast by the
// newest station innovations, in SHADOW TEST only (owner request, 14 Dec 2026). Nothing here changes the published forecast:
// scripts/held_shadow.mjs logs the forecasts at the stations and scores them causally against the values that arrive later
// (data/held_score.json); the page keeps the raw model (CLAUDE.md rules 6 and 7) until those scores show a gain and the
// owner decides.
//
// At the issue time t0, each station s with a fresh value gives the log innovation
//   r_s = ln(obs_s + c) - ln(base_s + c),  c = 2 µg/m³ (base: GEOS-FP at the station and the time of the value)
// For a forecast at (x, t0 + L), L = 1..72 h:
//   r_eul = Gaussian-kernel mean of r around x (σ = 100 km, prior weight 0.2 toward 0), × exp(-L / 24 h): the local part
//           (emissions near the site, siting, calibration), which stays where it is and fades;
//   r_lag = the same mean (σ = 120 km) around the point the air at (x, t0 + L) came from at t0 (RK2 back-trajectory in the
//           forecast 10-m wind), × exp(-L / 36 h) × exp(-0.08 × rain mm along the path): the transported part (smoke, dust),
//           washed out by rain;
//   wLag = min(0.80, 0.20 + 0.025 L + 0.25 fTrans), wEul = 1 - wLag, with fTrans = (dust + sea salt + 0.5 × 1.375 × SO4) / PM2.5
//           of the model (dust and sea-salt plumes travel; urban carbon stays local);
//   pm = max(0, (base + c) × exp(clamp(wEul r_eul + wLag r_lag, ±1.8)) - c).
// The decays bring the adjustment to about a tenth by 72 h and on toward 0 over days 4–5 (no cut); after 120 h, the base.
// Layer 2 of the two-layer method: the base is either the raw model or the speciated base of Layer 1 (below).
//
// The kernel estimate is Σ w r / (Σ w + prior): with few or distant stations it shrinks to 0 (the base). Leave-station-out:
// the same with the station's own value left out (excludeLoc), the honest test of what the method adds at a place without a
// station. Pure functions, no dependencies (Node 22).

export const HELD_DEFAULTS = {
  offset: 2, sigmaEulKm: 100, sigmaLagKm: 120, priorWeight: 0.2, tauEulH: 24, tauLagH: 36, washoutPerMm: 0.08, clamp: 1.8, maxLeadH: 120, cellDeg: 2,
  wLag0: 0.2, wLagPerH: 0.025, wLagTrans: 0.25, wLagMax: 0.8, so4ToAs: 1.375, so4Transport: 0.5, fTransDefault: 0.35, cutSigmas: 3,
  dtH: 1, high: 35.4, minHours: 18,
};
export const HELD = HELD_DEFAULTS;
const R_EARTH = 6371, M_DEG = 111320, RAD = Math.PI / 180;
export const kmBetween = (a1, o1, a2, o2) => {
  let d = Math.abs(o2 - o1) % 360; if (d > 180) d = 360 - d;
  const x = d * RAD * Math.cos((a1 + a2) / 2 * RAD), y = (a2 - a1) * RAD; return R_EARTH * Math.hypot(x, y);
};
const wrapLon = o => ((((o + 180) % 360) + 360) % 360) - 180;

/** ln(obs + c) - ln(base + c); null when either is missing or negative */
export function logInnovation(obs, base, c = HELD.offset) {
  if (!Number.isFinite(obs) || !Number.isFinite(base) || obs < 0 || base < 0) return null; return Math.log(obs + c) - Math.log(base + c);
}

/** fraction of the model PM2.5 that travels: (dust + sea salt + 0.5 × inorganic) / PM2.5 of the four groups (components()),
 *  within 0..1; null without PM2.5. Takes the model fields (dusmass25, sssmass25, so4smass, pm25, one unit) or the groups. */
export function transportFraction(x) {
  const c = x && 'carb' in x ? x : components(x || {}); if (!c) return null; const pm = c.carb + c.inorg + c.dust + c.salt; if (!(pm > 0)) return null;
  const f = (c.dust + c.salt + HELD.so4Transport * c.inorg) / pm; return Number.isFinite(f) ? Math.min(1, Math.max(0, f)) : null;
}

/** blend weights at lead leadH (h) for a transport fraction fTrans (null: the default) */
export function transportWeight(leadH, fTrans) {
  const f = fTrans == null || !Number.isFinite(fTrans) ? HELD.fTransDefault : Math.min(1, Math.max(0, fTrans));
  const wLag = Math.min(HELD.wLagMax, HELD.wLag0 + HELD.wLagPerH * Math.max(0, leadH) + HELD.wLagTrans * f);
  return { wLag, wEul: 1 - wLag };
}

/** Points [{ lat, lon, r, loc }] -> an index on a grid of cellDeg cells. query(lat, lon, sigmaKm, { excludeLoc, prior })
 *  -> { est, wsum, n }: est = Σ w r / (Σ w + prior), w = exp(-d² / 2σ²) within 3σ; excludeLoc leaves one location out. */
export function buildSpatialIndex(points, cellDeg = HELD.cellDeg) {
  const cells = new Map(), key = (j, i) => j * 1000 + i, cj = lat => Math.floor((lat + 90) / cellDeg), ci = lon => Math.floor((wrapLon(lon) + 180) / cellDeg);
  const nx = Math.round(360 / cellDeg), ny = Math.round(180 / cellDeg);
  const pts = points.filter(p => Number.isFinite(p.lat) && Number.isFinite(p.lon) && Number.isFinite(p.r));
  for (const p of pts) { const k = key(Math.min(ny - 1, cj(p.lat)), ci(p.lon) % nx); if (!cells.has(k)) cells.set(k, []); cells.get(k).push(p); }
  function query(lat, lon, sigmaKm, { excludeLoc = null, prior = HELD.priorWeight } = {}) {
    const cut = HELD.cutSigmas * sigmaKm, dj = Math.ceil(cut / 111 / cellDeg), j0 = cj(lat);
    const cosl = Math.max(0.05, Math.cos(Math.min(89, Math.abs(lat) + dj * cellDeg) * RAD)), di = Math.min(Math.ceil(nx / 2), Math.ceil(cut / (111 * cosl) / cellDeg)), i0 = ci(lon);
    let sw = 0, swr = 0, n = 0; const s2 = 2 * sigmaKm * sigmaKm, seen = new Set();
    for (let j = Math.max(0, j0 - dj); j <= Math.min(ny - 1, j0 + dj); j++) for (let ii = i0 - di; ii <= i0 + di; ii++) {
      const i = ((ii % nx) + nx) % nx, k = key(j, i); if (seen.has(k)) continue; seen.add(k); const c = cells.get(k); if (!c) continue;
      for (const p of c) { if (excludeLoc != null && p.loc === excludeLoc) continue; const d = kmBetween(lat, lon, p.lat, p.lon); if (d > cut) continue;
        const w = Math.exp(-d * d / s2); sw += w; swr += w * p.r; n++; }
    }
    return { est: sw > 0 ? swr / (sw + prior) : 0, wsum: sw, n };
  }
  return { query, size: pts.length };
}

/** RK2 (midpoint) back-trajectory from (lat, lon) at tEnd (ms) back to t0 (ms) in steps of dtH hours.
 *  wind(lat, lon, t) -> [u, v] m/s or null; rain(lat, lon, t) -> mm/h or null (optional).
 *  -> { lat, lon, rainMm, steps, ok } (ok false when the wind was missing somewhere: the path stops there) */
export function backTrajectory(lat, lon, tEnd, t0, wind, rain = null, dtH = HELD.dtH) {
  let a = lat, o = wrapLon(lon), t = tEnd, rainMm = 0, steps = 0;
  const move = (a1, o1, u, v, h) => { const s = h * 3600, na = Math.max(-89.9, Math.min(89.9, a1 + v * s / M_DEG));
    return [na, wrapLon(o1 + u * s / (M_DEG * Math.max(0.05, Math.cos(a1 * RAD))))]; };
  while (t > t0 + 1) {
    const h = Math.min(dtH, (t - t0) / 3600e3), w1 = wind(a, o, t); if (!w1) return { lat: a, lon: o, rainMm, steps, ok: false };
    const [am, om] = move(a, o, -w1[0], -w1[1], h / 2), w2 = wind(am, om, t - h * 1800e3); if (!w2) return { lat: a, lon: o, rainMm, steps, ok: false };
    if (rain) { const r = rain(am, om, t - h * 1800e3); if (r > 0) rainMm += r * h; }
    [a, o] = move(a, o, -w2[0], -w2[1], h); t -= h * 3600e3; steps++;
  }
  return { lat: a, lon: o, rainMm, steps, ok: true };
}

/** the HELD value of one forecast: base (µg/m³), rEul and rLag (kernel estimates, before decay), leadH, fTrans, rainMm, mode
 *  ('blend', or 'eul' / 'lag' for one component alone) -> { pm, adj, wLag, wEul, dEul, dLag }; after maxLeadH (120 h) or for
 *  lead <= 0 the base itself */
export function applyHeld(base, { rEul = 0, rLag = 0, leadH, fTrans = null, rainMm = 0, mode = 'blend' }) {
  if (!Number.isFinite(base) || base < 0) return { pm: null, adj: 0 };
  if (!(leadH > 0) || leadH > HELD.maxLeadH) return { pm: base, adj: 0, wLag: 0, wEul: 1, dEul: 0, dLag: 0 };
  // mode 'eul' / 'lag': one component alone (the hindcast's P3_Eul and P3_Lag)
  const tw = transportWeight(leadH, fTrans), wLag = mode === 'eul' ? 0 : mode === 'lag' ? 1 : tw.wLag, wEul = 1 - wLag, dEul = Math.exp(-leadH / HELD.tauEulH), dLag = Math.exp(-leadH / HELD.tauLagH) * Math.exp(-HELD.washoutPerMm * Math.max(0, rainMm || 0));
  const adj = Math.max(-HELD.clamp, Math.min(HELD.clamp, wEul * (rEul || 0) * dEul + wLag * (rLag || 0) * dLag));
  return { pm: heldValue(base, adj), adj, wLag, wEul, dEul, dLag };
}
/** base with a log adjustment applied */
export const heldValue = (base, adj, c = HELD.offset) => (Number.isFinite(base) && base >= 0 ? Math.max(0, (base + c) * Math.exp(adj) - c) : null);

// ---- Layer 1, the speciated base (owner request, 14 Dec 2026): GEOS-FP pm25 split into four groups and re-weighted,
//   carbon = pm25 - dust - sea salt - inorganic (>= 0), inorganic = 1.375 × so4smass, dust = dusmass25, sea salt = sssmass25,
// scaled together when dust + sea salt + inorganic exceed pm25, so the four always add up to pm25. The weights
// [carbon, inorganic, dust, sea salt] are fitted in square-root space (Gauss-Newton, region-balanced row weights
// 1 / sqrt(stations of the region), ridge prior toward 1) within physical bounds:
//   free          all four within 0.1–3
//   natural       carbon and inorganic fixed at 1; dust and sea salt within 0.25–1 (only GOCART's dust and sea salt lowered)
//   anthro_floor  carbon and inorganic within 1–1.75 (never below the model: smoke and urban alerts are kept), dust and
//                 sea salt within 0.25–1 (the default)
// They are used only while a leave-one-region-out test beats the raw model (lower RMSE, no larger FAR, no lower CSI, no fewer
// hits above 35.4 µg/m³); otherwise [1, 1, 1, 1], the raw model.
export const SPECIES = ['carb', 'inorg', 'dust', 'salt'];
export const SPECIES_MODES = ['free', 'natural', 'anthro_floor'];
/** the four groups of one model point (all in one unit, µg/m³), adding up to pm25; null without pm25 */
export function components({ dusmass25 = 0, sssmass25 = 0, so4smass = 0, pm25 }) {
  if (!Number.isFinite(pm25) || pm25 < 0) return null;
  let dust = Math.max(0, dusmass25 || 0), salt = Math.max(0, sssmass25 || 0), inorg = Math.max(0, HELD.so4ToAs * (so4smass || 0)); const nat = dust + salt + inorg;
  if (nat > pm25) { const k = nat > 0 ? pm25 / nat : 0; dust *= k; salt *= k; inorg *= k; }
  return { carb: Math.max(0, pm25 - dust - salt - inorg), inorg, dust, salt };
}
/** [[lo, hi] × 4] in SPECIES order */
export function speciesBounds(mode = 'anthro_floor') {
  if (mode === 'natural') return [[1, 1], [1, 1], [0.25, 1], [0.25, 1]];
  if (mode === 'anthro_floor') return [[1, 1.75], [1, 1.75], [0.25, 1], [0.25, 1]];
  if (mode === 'free') return [[0.1, 3], [0.1, 3], [0.1, 3], [0.1, 3]];
  throw new Error(`unknown species mode ${mode}`);
}
const wArr = w => (Array.isArray(w) ? w : SPECIES.map(k => (w && w[k] != null ? w[k] : 1)));
/** Σ w_k c_k (w: array in SPECIES order or { carb, inorg, dust, salt }) */
export const applySpeciesWeights = (c, w) => { const a = wArr(w); return c ? SPECIES.reduce((s, k, i) => s + a[i] * (c[k] || 0), 0) : null; };
const solve = (A, b) => {   // small dense system, Gaussian elimination with pivoting
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) { let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r; [M[c], M[p]] = [M[p], M[c]];
    if (Math.abs(M[c][c]) < 1e-12) return null; for (let r = 0; r < n; r++) if (r !== c) { const f = M[r][c] / M[c][c]; for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k]; } }
  return M.map((r, i) => r[n] / r[i]);
};
/** rows [{ obs, comp: { carb, inorg, dust, salt }, region? , loc? }] -> { w: [4], obj, iters, n }.
 *  Minimises (1 / Σω) Σ ω (√obs - √(Σ w c))² + reg Σ (w - 1)² within the bounds of the mode. */
export function fitSpeciesWeights(rows, { mode = 'anthro_floor', reg = 0.5, iters = 40 } = {}) {
  const B = speciesBounds(mode), R = rows.filter(r => Number.isFinite(r.obs) && r.obs >= 0 && r.comp);
  if (!R.length) return { w: [1, 1, 1, 1], n: 0, iters: 0 };
  const st = new Map(); for (const r of R) { const g = r.region ?? 'all'; if (!st.has(g)) st.set(g, new Set()); st.get(g).add(r.loc ?? r); }
  const om = R.map(r => 1 / Math.sqrt(st.get(r.region ?? 'all').size)), W = om.reduce((a, b) => a + b, 0);
  const X = R.map(r => SPECIES.map(k => r.comp[k] || 0)), y = R.map(r => Math.sqrt(r.obs));
  const free = SPECIES.map((_, k) => B[k][1] > B[k][0]), clip = w => w.map((v, k) => Math.min(B[k][1], Math.max(B[k][0], v)));
  const objective = w => { let s = 0; for (let q = 0; q < R.length; q++) { const m = Math.max(1e-4, X[q].reduce((a, c, k) => a + c * w[k], 0)); s += om[q] * (y[q] - Math.sqrt(m)) ** 2; }
    return s / W + reg * w.reduce((a, v) => a + (v - 1) ** 2, 0); };
  let w = clip([1, 1, 1, 1]), f = objective(w), it = 0;
  for (; it < iters; it++) {
    const idx = SPECIES.map((_, k) => k).filter(k => free[k]); if (!idx.length) break;
    const H = idx.map(() => idx.map(() => 0)), g = idx.map(() => 0);
    for (let q = 0; q < R.length; q++) { const m = Math.max(1e-4, X[q].reduce((a, c, k) => a + c * w[k], 0)), sm = Math.sqrt(m), e = y[q] - sm;
      const J = idx.map(k => -X[q][k] / (2 * sm));
      for (let a = 0; a < idx.length; a++) { g[a] += om[q] * J[a] * e / W; for (let b = 0; b < idx.length; b++) H[a][b] += om[q] * J[a] * J[b] / W; } }
    idx.forEach((k, a) => { H[a][a] += reg; g[a] += reg * (w[k] - 1); });
    const d = solve(H, g.map(v => -v)); if (!d) break;
    let step = 1, moved = false;
    for (let h = 0; h < 12; h++, step /= 2) { const nw = w.slice(); idx.forEach((k, a) => { nw[k] += step * d[a]; }); const cw = clip(nw), nf = objective(cw);
      if (nf < f - 1e-12) { const dm = Math.max(...cw.map((v, k) => Math.abs(v - w[k]))); w = cw; f = nf; moved = dm > 1e-7; break; } }
    if (!moved) break;
  }
  return { w: w.map(v => Math.round(v * 1e4) / 1e4), obj: f, iters: it, n: R.length };
}

/** leave-one-region-out test of the speciated base: rows [{ obs, comp, region, loc, t }] -> { pass, reason, w (the weights to
 *  use: fitted on all rows when the test passes, else [1, 1, 1, 1]), wFitted, pooled: { raw, cand }, daily: { raw, cand },
 *  regions }. Pooled over the left-out regions: lower RMSE, no larger FAR, no lower CSI and no fewer hits than the raw model. */
export function evaluateLoroSpecies(rows, { mode = 'anthro_floor', reg = 0.5, minRegionStations = 3 } = {}) {
  const R = rows.filter(r => r.comp && Number.isFinite(r.obs)), byReg = new Map();
  for (const r of R) { if (!byReg.has(r.region)) byReg.set(r.region, { rows: [], st: new Set() }); const g = byReg.get(r.region); g.rows.push(r); g.st.add(r.loc ?? r); }
  const regs = [...byReg].filter(([, g]) => g.st.size >= minRegionStations).map(([k]) => k), regions = {}, pred = [];
  for (const g of regs) {
    const { w } = fitSpeciesWeights(R.filter(r => r.region !== g), { mode, reg }), a = newStats(), b = newStats();
    for (const r of byReg.get(g).rows) { const m0 = applySpeciesWeights(r.comp, [1, 1, 1, 1]), m1 = applySpeciesWeights(r.comp, w);
      addStats(a, r.obs, m0); addStats(b, r.obs, m1); pred.push({ loc: r.loc, t: r.t ?? 0, obs: r.obs, region: g, pred: { raw: m0, cand: m1 } }); }
    regions[g] = { w, n: byReg.get(g).rows.length, stations: byReg.get(g).st.size, raw: finStats(a), cand: finStats(b) };
  }
  const S = scorePredictions(pred), P = { raw: S.hourly.all?.World?.raw ?? null, cand: S.hourly.all?.World?.cand ?? null };
  const D = { raw: S.daily.all?.World?.raw ?? null, cand: S.daily.all?.World?.cand ?? null }, wFitted = fitSpeciesWeights(R, { mode, reg }).w;
  let pass = false, reason;
  if (regs.length < 2) reason = 'fewer than 2 regions to leave out';
  else { const gt = gate(P.cand, P.raw); pass = gt.pass; reason = gt.pass ? 'passed the leave-one-region-out test' : gt.reason; }
  return { mode, reg, pass, reason, w: pass ? wFitted : [1, 1, 1, 1], wFitted, pooled: P, daily: D, regions };
}

// ---- scores: n, mean obs and model, bias, MAE, RMSE, r, and the hours (or days) above HELD.high: hits, misses, false
// alarms, POD, FAR, CSI. Accumulators are plain objects, so they can be stored and added up later.
export const newStats = () => ({ n: 0, so: 0, sm: 0, soo: 0, smm: 0, som: 0, sae: 0, hit: 0, miss: 0, fa: 0 });
export function addStats(s, o, m, high = HELD.high) {
  if (!Number.isFinite(o) || !Number.isFinite(m)) return s;
  s.n++; s.so += o; s.sm += m; s.soo += o * o; s.smm += m * m; s.som += o * m; s.sae += Math.abs(m - o);
  if (o > high && m > high) s.hit++; else if (o > high) s.miss++; else if (m > high) s.fa++; return s;
}
export function mergeStats(a, b) { for (const k of Object.keys(newStats())) a[k] += b[k] || 0; return a; }
export function finStats(s) {
  if (!s || !s.n) return null; const f = x => (x == null || !Number.isFinite(x) ? null : Math.round(x * 100) / 100);
  const mo = s.so / s.n, mm = s.sm / s.n, vo = s.soo / s.n - mo * mo, vm = s.smm / s.n - mm * mm, cov = s.som / s.n - mo * mm;
  return { n: s.n, obs: f(mo), model: f(mm), bias: f(mm - mo), mae: f(s.sae / s.n), rmse: f(Math.sqrt(Math.max(0, (s.soo - 2 * s.som + s.smm) / s.n))),
    r: f(vo > 0 && vm > 0 ? cov / Math.sqrt(vo * vm) : null), hit: s.hit, miss: s.miss, fa: s.fa,
    pod: f(s.hit + s.miss ? s.hit / (s.hit + s.miss) : null), far: f(s.hit + s.fa ? s.fa / (s.hit + s.fa) : null), csi: f(s.hit + s.miss + s.fa ? s.hit / (s.hit + s.miss + s.fa) : null) };
}

/** rows [{ loc, t (ms, the hour the value stands for), obs, pred: { method: value }, region?, lead? (a group, e.g. lead day),
 *  day? (the 24-h window: default the UTC day of t) }]
 *  -> { hourly: { group: { region: { method: stats } } }, daily: ... } with 'World' too; daily = 24-h means of each
 *  station, window and group with at least HELD.minHours hours where every method has a value */
export function scorePredictions(rows, { high = HELD.high, minHours = HELD.minHours } = {}) {
  const H = {}, D = {}, days = new Map();
  const cell = (M, g, reg, m) => (((M[g] ??= {})[reg] ??= {})[m] ??= newStats());
  for (const r of rows) {
    const g = r.lead ?? 'all', reg = r.region ?? 'World', ms = Object.keys(r.pred || {}); if (!Number.isFinite(r.obs) || !ms.length) continue;
    if (!ms.every(m => Number.isFinite(r.pred[m]))) continue;
    for (const R of reg === 'World' ? ['World'] : [reg, 'World']) for (const m of ms) addStats(cell(H, g, R, m), r.obs, r.pred[m], high);
    const k = `${r.loc}|${r.day ?? new Date(r.t).toISOString().slice(0, 10)}|${g}`; let x = days.get(k);
    if (!x) days.set(k, x = { g, reg, n: 0, o: 0, p: Object.fromEntries(ms.map(m => [m, 0])) });
    x.n++; x.o += r.obs; for (const m of ms) x.p[m] = (x.p[m] ?? 0) + r.pred[m];
  }
  for (const x of days.values()) { if (x.n < minHours) continue;
    for (const R of x.reg === 'World' ? ['World'] : [x.reg, 'World']) for (const m of Object.keys(x.p)) addStats(cell(D, x.g, R, m), x.o / x.n, x.p[m] / x.n, high); }
  const fin = M => Object.fromEntries(Object.entries(M).map(([g, regs]) => [g, Object.fromEntries(Object.entries(regs).map(([R, ms]) => [R, Object.fromEntries(Object.entries(ms).map(([m, s]) => [m, finStats(s)]))]))]));
  return { hourly: fin(H), daily: fin(D) };
}

/** the gate of rule 6 on one pair of stats: { pass, reason } (lower RMSE, hits >= raw, FAR <= raw, CSI >= raw) */
export function gate(cand, raw) {
  if (!cand || !raw) return { pass: false, reason: 'no scores yet' };
  if (!(cand.rmse < raw.rmse)) return { pass: false, reason: `RMSE not lower (${cand.rmse} vs ${raw.rmse})` };
  if (cand.hit < raw.hit) return { pass: false, reason: `fewer high hours caught (${cand.hit} vs ${raw.hit})` };
  if ((cand.far ?? 0) > (raw.far ?? 0)) return { pass: false, reason: `larger false-alarm share (${cand.far} vs ${raw.far})` };
  if ((cand.csi ?? 0) < (raw.csi ?? 0)) return { pass: false, reason: `lower CSI (${cand.csi} vs ${raw.csi})` };
  return { pass: true, reason: 'lower RMSE, no fewer hits, no larger false-alarm share, no lower CSI' };
}
