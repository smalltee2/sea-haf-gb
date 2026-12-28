"""Held-out test of the measured weather corrections (2-m temperature, 10-m wind speed, and what can be said of rain) on the METAR
pair logs wx/wxpairs-*.csv.gz (scripts/wxobs.mjs). Owner, 14 Dec 2026; first run 28 Dec 2026. Offline: nothing on the page uses it
and it writes no constants (CLAUDE.md rules 6 and 7). Leads of the logs are 7-19 h, so longer leads cannot be judged from them.
Causal: the correction of an ECMWF run uses reports from the 7 days before the run's own time. Methods (error = observed - model):
  regHour   mean error of the region (score.mjs) by local solar time (3-h bins), the station's own 5-degree box left out
  regElev   the same plus the region's slope of that error on the station height (temperature only)
  regRatio  observed / model mean speed of the region by local solar time, box left out (wind only)
  other     leave-one-region-out: mean error by solar time over all other regions (temperature: and their slope on height)
  dayout    leave-one-day-out: the region x solar time table of all other days (not causal, box left in)
  station   mean error of the station, shrunk by n/(n+20);  stHour  the same by solar time, shrunk toward the station's mean
  spread    the station errors within 500 km, itself and any within 1 km left out, weights exp(-km/100), shrunk by the weight sum + 0.5
            (what a corrected map shows between stations);  far100  the same with all stations within 100 km left out
Intervals: bootstrap of whole days of the difference to raw. Needs numpy, pandas, scipy.  Run: python3 scripts/wx_test.py <folder of wxpairs-*>"""
import sys, glob, numpy as np, pandas as pd
from scipy.spatial import cKDTree
REG = [('Europe', lambda a, o: (a >= 35) & (a <= 72) & (o >= -25) & (o < 40)), ('Middle East', lambda a, o: (a >= 12) & (a < 42) & (o >= 34) & (o < 63)),
  ('Africa', lambda a, o: (a >= -36) & (a < 38) & (o >= -20) & (o < 52)), ('South Asia', lambda a, o: (a >= 5) & (a < 37) & (o >= 60) & (o < 92)),
  ('Southeast Asia', lambda a, o: (a >= -11) & (a < 28) & (o >= 92) & (o < 141)), ('East Asia', lambda a, o: (a >= 18) & (a < 55) & (o >= 100) & (o < 150)),
  ('North & Central Asia', lambda a, o: (a >= 35) & (o >= 40)), ('North America', lambda a, o: (a >= 15) & (o >= -170) & (o < -50)),
  ('South & Central America', lambda a, o: (a < 15) & (o >= -120) & (o < -30)), ('Oceania', lambda a, o: (a < 0) & (o >= 110)), ('Other', lambda a, o: a == a)]   # as REGIONS of score.mjs
NAMES = [r[0] for r in REG]; NR = len(REG); K = 20; WARM = 3

def load(folder):
    d = pd.concat([pd.read_csv(f) for f in sorted(glob.glob(folder + '/wxpairs-*.csv.gz'))], ignore_index=True)
    d = d[(d.lat > -90)].drop_duplicates(['id', 't']); d['t'] = pd.to_datetime(d.t, utc=True, format='mixed').dt.tz_localize(None)
    d['rt'] = pd.to_datetime(d.run.astype(str), format='%Y%m%d%H'); d.loc[d.elev > 6000, 'elev'] = np.nan
    a, o = d.lat.values, d.lon.values; d['reg'] = np.select([f(a, o) for _, f in REG], range(NR), NR - 1)
    h = (d.t - d.t.dt.normalize()).dt.total_seconds() / 3600; d['bin'] = (((h + o / 15) % 24) / 3).astype(int) % 8
    d['box'] = (np.floor(a / 5) * 1000 + np.floor(o / 5)).astype(int); d['day'] = d.t.dt.normalize(); d['s'], ids = pd.factorize(d.id)
    d['mws'] = np.hypot(d.mod_u, d.mod_v); return d.reset_index(drop=True), ids

def nbrs(xy, same, rmax=500, k=60, L=100.):
    r = np.radians(xy); X = np.c_[np.cos(r[:, 0]) * np.cos(r[:, 1]), np.cos(r[:, 0]) * np.sin(r[:, 1]), np.sin(r[:, 0])] * 6371
    D, I = cKDTree(X).query(X, k=min(k + 200, len(X)) if same > 1 else k, distance_upper_bound=rmax); bad = (D <= same) | ~np.isfinite(D); I[bad] = 0
    W = np.exp(-np.where(bad, 1e9, D) / L); return I, W

def causal(d, e, obs, mod, ratio, NB):
    ns = d.s.max() + 1; reg, bn, s, box = (d[c].values for c in ('reg', 'bin', 's', 'box')); el = np.clip(np.nan_to_num(d.elev.values), 0, 4000) / 1000
    bx = pd.factorize(reg * 1e7 + (box + 50000))[0]; g = reg * 8 + bn; gx = bx * 8 + bn; t, rt = d.t.values, d.rt.values
    out = {m: np.full(len(d), np.nan) for m in (['regHour', 'regRatio', 'other'] if ratio else ['regHour', 'regElev', 'other']) + ['station', 'stHour', 'spread', 'far100']}
    for r in np.unique(rt):
        if r - t.min() < np.timedelta64(WARM, 'D'): continue
        tr = np.flatnonzero((t < r) & (t >= r - np.timedelta64(7, 'D'))); te = np.flatnonzero(rt == r); bc = lambda k, w, n: np.bincount(k[tr], w, n)
        one = np.ones(len(tr)); E = e[tr]; nb_ = (bx.max() + 1) * 8
        G, Gn, Bx, Bn = bc(g, E, NR * 8), bc(g, one, NR * 8), bc(gx, E, nb_), bc(gx, one, nb_)
        S, n = G[g[te]] - Bx[gx[te]], Gn[g[te]] - Bn[gx[te]]; rh = S / (n + K); out['regHour'][te] = rh
        if ratio:
            q = [bc(g, w[tr], NR * 8)[g[te]] - bc(gx, w[tr], nb_)[gx[te]] for w in (obs, mod)]; c = K * np.divide(q[1], n, out=np.ones(len(te)), where=n > 0)
            out['regRatio'][te] = mod[te] * ((q[0] + c) / (q[1] + c) - 1)
            A = np.array([(G[b::8].sum() - G[b::8]) / (Gn[b::8].sum() - Gn[b::8]) for b in range(8)]); out['other'][te] = A[bn[te], reg[te]]
        else:
            rs = E - (G / np.maximum(Gn, 1))[g[tr]]; x = el[tr]; X = bc(g, x, NR * 8) / np.maximum(Gn, 1); xc = x - X[g[tr]]
            sl = np.bincount(reg[tr], rs * xc, NR) / (np.bincount(reg[tr], xc * xc, NR) + 50); out['regElev'][te] = rh + sl[reg[te]] * (el[te] - X[g[te]])
            sxy, sxx = np.bincount(reg[tr], rs * xc, NR), np.bincount(reg[tr], xc * xc, NR); so = (sxy.sum() - sxy) / (sxx.sum() - sxx)
            XS = X * Gn; A = np.array([[(G[b::8].sum() - G[b + 8 * k]) / (Gn[b::8].sum() - Gn[b + 8 * k]) for k in range(NR)] for b in range(8)]); XA = np.array([[(XS[b::8].sum() - XS[b + 8 * k]) / (Gn[b::8].sum() - Gn[b + 8 * k]) for k in range(NR)] for b in range(8)])
            out['other'][te] = A[bn[te], reg[te]] + so[reg[te]] * (el[te] - XA[bn[te], reg[te]])
        Ss, Sn = bc(s, E, ns), bc(s, one, ns); sm = Ss / (Sn + K); out['station'][te] = sm[s[te]]
        sb = s * 8 + bn; Bs, Bm = bc(sb, E, ns * 8), bc(sb, one, ns * 8); m = sm[s[te]]; out['stHour'][te] = m + (Bs[sb[te]] - Bm[sb[te]] * m) / (Bm[sb[te]] + 5)
        has = Sn > 5; mean = np.where(has, Ss / np.maximum(Sn, 1), 0)
        for nm, (I, W) in zip(('spread', 'far100'), NB): w = W * has[I]; f = (w * mean[I]).sum(1) / (w.sum(1) + 0.5); out[nm][te] = f[s[te]]
    gd = pd.factorize(d.day)[0]; nd = gd.max() + 1; A = np.bincount(g * nd + gd, e, NR * 8 * nd).reshape(-1, nd); C = np.bincount(g * nd + gd, None, NR * 8 * nd).reshape(-1, nd)
    out['dayout'] = ((A.sum(1)[g] - A[g, gd]) / (C.sum(1)[g] - C[g, gd] + K)); return out

def table(d, obs, mod, P, thr, regions=None):
    np.seterr(invalid="ignore", divide="ignore"); ok = np.isfinite(P['regHour']); day = pd.factorize(d.day[ok])[0]; nd = day.max() + 1; o = obs[ok]; rg = d.reg.values[ok]; rng = np.random.default_rng(1); BI = rng.integers(0, nd, (1000, nd))
    print(f'{ok.sum()} reports, {nd} days; * = 95 % interval of the difference to raw excludes 0')
    for name in ['World'] + (regions or NAMES[:-1]):
        q = np.ones(len(o), bool) if name == 'World' else rg == NAMES.index(name)
        if q.sum() < 500: continue
        base = None
        for m in ['raw'] + (list(P) if name == 'World' else ['regHour', 'regRatio' if 'regRatio' in P else 'regElev', 'station', 'stHour', 'spread', 'far100']):
            v = mod[ok][q] + (0 if m == 'raw' else P[m][ok][q]); v = np.maximum(v, 0) if thr else v; oo = o[q]; dd = day[q]; bc = lambda w: np.bincount(dd, w, nd)
            A = [bc(np.ones(len(v))), bc(v - oo), bc((v - oo) ** 2)] + [bc(((a) & (b)).astype(float)) for T in thr for a, b in ((oo >= T, v >= T), (oo >= T, v < T), (oo < T, v >= T))]; A = np.array(A)
            def f(Z):
                r = [np.sqrt(Z[2] / Z[0])]
                for i in range(len(thr)): h, mi, fa = Z[3 + 3 * i:6 + 3 * i]; e = (h + mi) * (h + fa) / Z[0]; r += [h / (h + mi), fa / np.maximum(h + fa, 1), (h - e) / np.maximum(h + mi + fa - e, 1)]
                return np.array(r)
            c = f(A.sum(1)); bs = f(A[:, BI].sum(2))
            if m == 'raw': base, bb = c, bs
            lo, hi = np.nanpercentile(bs - bb, [2.5, 97.5], axis=1); st = lambda i: '*' if m != 'raw' and (lo[i] > 0 or hi[i] < 0) else ' '
            print(f'{name[:14]:14s} {m:9s} bias {A[1].sum() / A[0].sum():6.2f} rmse {c[0]:.3f}{st(0)}' + ''.join(f'  >={T}: pod {c[1 + 3 * i]:.3f}{st(1 + 3 * i)} far {c[2 + 3 * i]:.3f}{st(2 + 3 * i)} ets {c[3 + 3 * i]:.3f}{st(3 + 3 * i)}' for i, T in enumerate(thr)))

def main():
    d, _ = load(sys.argv[1]); print(f'{len(d)} METAR reports, {d.s.nunique()} stations, {d.t.min()} to {d.t.max()}, leads {d.lead.min()}-{d.lead.max()} h')
    xy = d.groupby('s')[['lat', 'lon']].first().values; NB = [nbrs(xy, 1), nbrs(xy, 100)]; what = sys.argv[2] if len(sys.argv) > 2 else 'all'
    if what in ('t', 'all'):
        x = d[d.obs_t.notna() & ((d.obs_t - d.mod_t).abs() < 20)].reset_index(drop=True); o, m = x.obs_t.values, x.mod_t.values
        print(f'\n2-m temperature (deg C): {(d.obs_t.notna()).sum() - len(x)} reports 20 deg or more from the model left out'); table(x, o, m, causal(x, o - m, o, m, False, NB), [])
    if what in ('w', 'all'):
        x = d[d.obs_ws.notna() & (d.obs_ws < 50)].reset_index(drop=True); o, m = x.obs_ws.values, x.mws.values
        print('\n10-m wind speed (m/s)'); table(x, o, m, causal(x, o - m, o, m, True, NB), [5, 10])
    if what in ('r', 'all'):
        r = d[d.obs_p1.notna() & (d.obs_p1 < 100)]; print(f'\nrain: {len(r)} reports with an amount, {(r.reg == NAMES.index("North America")).mean():.1%} in North America, {(r.obs_p1 == 0).sum()} of them 0 mm: the logs give an amount only when it rained')
        for T in (0.1, 0.5, 2.5): w = r[r.obs_p1 >= T]; print(f'  observed >= {T}: {len(w)}, ECMWF mean rate of the 3 h >= {T}: caught {(w.mod_r >= T).mean():.3f}; mean observed {w.obs_p1.mean():.2f}, model {w.mod_r.mean():.2f}')
        u = d[(d.reg == NAMES.index('North America')) & d.id.str.startswith('K')]; wet = u.groupby('s').obs_p1.count(); u = u[u.s.isin(wet[wet > 0].index) & (u.t.dt.minute >= 50)]
        o = u.obs_p1.fillna(0) >= .5; m = u.mod_r >= .5; h = (o & m).sum(); print(f'  US stations that reported rain at least once, hourly reports, a blank taken as dry (an assumption): n {len(u)}, >= 0.5 mm/h caught {h / o.sum():.3f} of {o.sum()}, false-alarm ratio {1 - h / m.sum():.3f}')
main()
