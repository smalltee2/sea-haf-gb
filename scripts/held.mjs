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
// After 72 h the forecast is the base (the decays have brought the adjustment to about a tenth by then).
//
// The kernel estimate is Σ w r / (Σ w + prior): with few or distant stations it shrinks to 0 (the base). Leave-station-out:
// the same with the station's own value left out (excludeLoc), the honest test of what the method adds at a place without a
// station. Pure functions, no dependencies (Node 22).

export const HELD = {
  offset: 2, sigmaEulKm: 100, sigmaLagKm: 120, priorWeight: 0.2, tauEulH: 24, tauLagH: 36, washoutPerMm: 0.08, clamp: 1.8, maxLeadH: 72,
  wLag0: 0.2, wLagPerH: 0.025, wLagTrans: 0.25, wLagMax: 0.8, so4ToAs: 1.375, so4Transport: 0.5, fTransDefault: 0.35, cutSigmas: 3,
  dtH: 1, high: 35.4, minHours: 18,
};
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

/** fraction of the model PM2.5 that travels: (dust + sea salt + 0.5 × 1.375 × SO4) / PM2.5, within 0..1; null without PM2.5.
 *  Fields in any one unit (µg/m³ or kg/m³), all the same. */
export function transportFraction({ dusmass25 = 0, sssmass25 = 0, so4smass = 0, pm25 }) {
  if (!(pm25 > 0)) return null;
  const f = ((dusmass25 || 0) + (sssmass25 || 0) + HELD.so4Transport * HELD.so4ToAs * (so4smass || 0)) / pm25;
  return Number.isFinite(f) ? Math.min(1, Math.max(0, f)) : null;
}

/** blend weights at lead leadH (h) for a transport fraction fTrans (null: the default) */
export function transportWeight(leadH, fTrans) {
  const f = fTrans == null || !Number.isFinite(fTrans) ? HELD.fTransDefault : Math.min(1, Math.max(0, fTrans));
  const wLag = Math.min(HELD.wLagMax, HELD.wLag0 + HELD.wLagPerH * Math.max(0, leadH) + HELD.wLagTrans * f);
  return { wLag, wEul: 1 - wLag };
}

/** Points [{ lat, lon, r, loc }] -> an index on a grid of cellDeg cells. query(lat, lon, sigmaKm, { excludeLoc, prior })
 *  -> { est, wsum, n }: est = Σ w r / (Σ w + prior), w = exp(-d² / 2σ²) within 3σ; excludeLoc leaves one location out. */
export function buildSpatialIndex(points, cellDeg = 1) {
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

/** the HELD value of one forecast: base (µg/m³), rEul and rLag (kernel estimates, before decay), leadH, fTrans, rainMm
 *  -> { pm, adj, wLag, wEul, dEul, dLag }; after maxLeadH (or for lead <= 0) the base itself */
export function applyHeld(base, { rEul = 0, rLag = 0, leadH, fTrans = null, rainMm = 0 }) {
  if (!(base >= 0)) return { pm: null, adj: 0 };
  if (!(leadH > 0) || leadH > HELD.maxLeadH) return { pm: base, adj: 0, wLag: 0, wEul: 1, dEul: 0, dLag: 0 };
  const { wLag, wEul } = transportWeight(leadH, fTrans), dEul = Math.exp(-leadH / HELD.tauEulH), dLag = Math.exp(-leadH / HELD.tauLagH) * Math.exp(-HELD.washoutPerMm * Math.max(0, rainMm || 0));
  const adj = Math.max(-HELD.clamp, Math.min(HELD.clamp, wEul * (rEul || 0) * dEul + wLag * (rLag || 0) * dLag));
  return { pm: heldValue(base, adj), adj, wLag, wEul, dEul, dLag };
}
/** base with a log adjustment applied */
export const heldValue = (base, adj, c = HELD.offset) => (base >= 0 ? Math.max(0, (base + c) * Math.exp(adj) - c) : null);

// ---- speciated base (hindcast only): PM2.5 = Σ w_k c_k over the model's components, w fitted on station pairs

/** components of one model point (µg/m³): dust, sea salt, sulphate (× 1.375, ammonium sulphate) and the rest of pm25 */
export function components({ dusmass25 = 0, sssmass25 = 0, so4smass = 0, pm25 }) {
  const du = Math.max(0, dusmass25 || 0), ss = Math.max(0, sssmass25 || 0), so4 = Math.max(0, HELD.so4ToAs * (so4smass || 0));
  return { du, ss, so4, rest: Math.max(0, (pm25 || 0) - du - ss - so4) };
}
export const SPECIES = ['du', 'ss', 'so4', 'rest'];

/** rows [{ obs, sp: { du, ss, so4, rest } }] -> { w: { name: weight } }: least squares of obs on the components with weights
 *  >= 0 and <= wMax, shrunk toward 1 (the raw model) by ridge × Σ c² (coordinate descent) */
export function fitSpeciesWeights(rows, names = SPECIES, { ridge = 0.1, wMax = 5, iters = 200 } = {}) {
  const X = rows.filter(r => Number.isFinite(r.obs) && r.sp).map(r => names.map(k => r.sp[k] || 0)), y = rows.filter(r => Number.isFinite(r.obs) && r.sp).map(r => r.obs);
  const p = names.length, w = new Array(p).fill(1), cc = new Array(p).fill(0);
  for (const x of X) for (let k = 0; k < p; k++) cc[k] += x[k] * x[k];
  if (!X.length) return { w: Object.fromEntries(names.map(k => [k, 1])), n: 0 };
  const pred = X.map(x => x.reduce((s, v, k) => s + v * w[k], 0));
  for (let it = 0; it < iters; it++) {
    let moved = 0;
    for (let k = 0; k < p; k++) {
      if (!(cc[k] > 0)) continue; const lam = ridge * cc[k]; let num = lam;
      for (let q = 0; q < X.length; q++) num += X[q][k] * (y[q] - pred[q] + w[k] * X[q][k]);
      const nw = Math.min(wMax, Math.max(0, num / (cc[k] + lam))), d = nw - w[k];
      if (d) { for (let q = 0; q < X.length; q++) pred[q] += d * X[q][k]; w[k] = nw; moved = Math.max(moved, Math.abs(d)); }
    }
    if (moved < 1e-6) break;
  }
  return { w: Object.fromEntries(names.map((k, i) => [k, Math.round(w[i] * 1000) / 1000])), n: X.length };
}
export const speciatedValue = (sp, w, names = SPECIES) => names.reduce((s, k) => s + (w[k] ?? 1) * (sp[k] || 0), 0);

/** leave-one-region-out test of the speciated base: rows [{ obs, sp, region, loc, t }] -> { regions, pooled: { raw, spec },
 *  pass, reason, w (fitted on all) }. Passes only when, pooled over the left-out regions, RMSE is lower, at least as many
 *  hours above HELD.high are caught and the false-alarm share is no larger. */
export function evaluateLoroSpecies(rows, names = SPECIES, { minRegionRows = 50, ridge = 0.1 } = {}) {
  const regs = [...new Set(rows.map(r => r.region))].filter(g => rows.filter(r => r.region === g).length >= minRegionRows);
  const raw = newStats(), spec = newStats(), regions = {};
  for (const g of regs) {
    const { w } = fitSpeciesWeights(rows.filter(r => r.region !== g), names, { ridge }), a = newStats(), b = newStats();
    for (const r of rows) if (r.region === g) { const m0 = names.reduce((s, k) => s + (r.sp[k] || 0), 0), m1 = speciatedValue(r.sp, w, names);
      addStats(a, r.obs, m0); addStats(b, r.obs, m1); addStats(raw, r.obs, m0); addStats(spec, r.obs, m1); }
    regions[g] = { w, raw: finStats(a), spec: finStats(b) };
  }
  const P = { raw: finStats(raw), spec: finStats(spec) }; let pass = false, reason;
  if (regs.length < 2) reason = 'fewer than 2 regions to leave out';
  else if (!(P.spec.rmse < P.raw.rmse)) reason = `RMSE not lower (${P.spec.rmse} vs ${P.raw.rmse})`;
  else if (P.spec.hit < P.raw.hit) reason = `fewer high hours caught (${P.spec.hit} vs ${P.raw.hit})`;
  else if ((P.spec.far ?? 0) > (P.raw.far ?? 0)) reason = `larger false-alarm share (${P.spec.far} vs ${P.raw.far})`;
  else { pass = true; reason = 'passed the leave-one-region-out test'; }
  return { regions, pooled: P, pass, reason, w: fitSpeciesWeights(rows, names, { ridge }).w };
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

/** the gate of rule 6 on one pair of stats: { pass, reason } (lower RMSE, hits >= raw, FAR <= raw) */
export function gate(cand, raw) {
  if (!cand || !raw) return { pass: false, reason: 'no scores yet' };
  if (!(cand.rmse < raw.rmse)) return { pass: false, reason: `RMSE not lower (${cand.rmse} vs ${raw.rmse})` };
  if (cand.hit < raw.hit) return { pass: false, reason: `fewer high hours caught (${cand.hit} vs ${raw.hit})` };
  if ((cand.far ?? 0) > (raw.far ?? 0)) return { pass: false, reason: `larger false-alarm share (${cand.far} vs ${raw.far})` };
  return { pass: true, reason: 'lower RMSE, no fewer hits, no larger false-alarm share' };
}
