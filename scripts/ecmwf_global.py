#!/usr/bin/env python3
"""Rain, 2-m temperature and 10-m wind maps of the whole world from ECMWF IFS HRES open data (CC BY 4.0), for the page's weather layers.

Owner, 14 Dec 2026: the same weather model as SEA-HAF (ECMWF IFS). The open data are the 0.25° grid (about 28 km) every 3 h
to 144 h, then every 6 h; this step reads the newest complete 00 or 12 UTC run to 144 h, only these four fields (2t, tp, 10u, 10v: byte ranges from
the .index files, as SEA-HAF's scripts/ecmwf_pr.py) from the public mirrors, and writes one byte per cell:

  <DATA>/w/<YYYYMMDDHH>/t<kk>.bin  2-m temperature at the step time: code = round((T °C + 60) × 2), 0.5 °C, -60 to +66.5 °C
  <DATA>/w/<YYYYMMDDHH>/r<kk>.bin  mean rain rate over the 3 h ending at the step: code = round(40 × √(mm/h)), to about 40 mm/h
                                     (none for step 0)
  <DATA>/w/<YYYYMMDDHH>/u<kk>.bin, v<kk>.bin  10-m wind components at the step time: code = round(2 × m/s) + 127, 0.5 m/s,
                                     -63.5 to +63.5 m/s (owner, 14 Dec 2026: wind too)
  255 = missing. Rows south to north (-90 to 90), columns west to east from -180, zlib-deflated; 1440 × 721.

and the "wx" part of <DATA>/latest.json (times of the steps, the grid, the folder). Keeps only the newest run. A run already
built is skipped. Never fails the job: the page keeps the last run (or shows no weather layer) when this step cannot read one.
Run: python3 scripts/ecmwf_global.py
"""
import datetime as dt, json, os, shutil, sys, time, urllib.request, zlib

MIRRORS = ['https://ecmwf-forecasts.s3.eu-central-1.amazonaws.com', 'https://storage.googleapis.com/ecmwf-open-data']
STEPS = list(range(0, 145, 3))
ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
DATA = os.environ.get('GB_DATA') or os.path.join(ROOT, 'data')
NX, NY = 1440, 721
MAX_AGE_H = 48   # an older run is taken off the page rather than shown as the forecast
WANT = ('2t', 'tp', '10u', '10v')


def warn(msg):
    print(f'ECMWF weather: {msg}')
    if os.environ.get('GITHUB_ACTIONS'):
        print(f'::warning title=ECMWF weather::{msg}')


def get(path, rng=None, tries=4):
    err = None
    for k in range(tries):
        for m in MIRRORS:
            try:
                h = {'User-Agent': 'sea-haf-gb-pipeline'}
                if rng:
                    h['Range'] = f'bytes={rng[0]}-{rng[0] + rng[1] - 1}'
                with urllib.request.urlopen(urllib.request.Request(f'{m}/{path}', headers=h), timeout=90) as r:
                    return r.read()
            except Exception as e:   # noqa: BLE001
                err = e
        time.sleep(2 * (k + 1))
    raise RuntimeError(f'{path}: {err}')


def run_path(day, hh, step):
    return f'{day}/{hh:02d}z/ifs/0p25/oper/{day}{hh:02d}0000-{step}h-oper-fc'


def ranges(day, hh, step):
    """byte ranges of the fields of WANT (2t, tp, 10u, 10v) in the GRIB file of one step"""
    out = {}
    for line in get(run_path(day, hh, step) + '.index').decode().splitlines():
        o = json.loads(line)
        if o.get('param') in WANT and o.get('levtype') == 'sfc':
            out[o['param']] = (o['_offset'], o['_length'])
    if set(out) != set(WANT):
        raise RuntimeError(f'step {step}: {sorted(out)} in the index')
    return out


def need_pygrib():
    """Makes `import pygrib` work (its wheels carry ecCodes); returns an error text or None (as SEA-HAF's ecmwf_pr.py)."""
    import importlib, site, subprocess
    try:
        importlib.import_module('pygrib')
        return None
    except ImportError:
        pass
    base = [sys.executable, '-m', 'pip', 'install', '--quiet', '--disable-pip-version-check', '--user', 'pygrib']
    r = subprocess.run(base, capture_output=True, text=True)
    if r.returncode and 'externally-managed' in (r.stderr + r.stdout):
        r = subprocess.run(base + ['--break-system-packages'], capture_output=True, text=True)
    if r.returncode:
        return (r.stderr or r.stdout).strip()[-300:]
    site.addsitedir(site.getusersitepackages())
    importlib.invalidate_caches()
    try:
        importlib.import_module('pygrib')
        return None
    except ImportError as e:
        return f'installed but not importable: {e}'


def field(buf):
    """a global 0.25° GRIB message -> array [721][1440], rows south to north, columns from -180"""
    import numpy as np, pygrib
    msg = pygrib.fromstring(buf)
    v = np.asarray(msg.values, dtype='float64')
    lats, lons = msg.latlons()
    if v.shape != (NY, NX):
        raise RuntimeError(f'grid {v.shape}, not {(NY, NX)}')
    la, lo = lats[:, 0], lons[0, :]
    if la[0] > la[-1]:
        v, la = v[::-1, :], la[::-1]
    lo = np.where(lo >= 180, lo - 360, lo)
    order = np.argsort(lo, kind='stable')
    v, lo = v[:, order], lo[order]
    if abs(la[0] + 90) > 1e-3 or abs(lo[0] + 180) > 1e-3 or abs(lo[1] - lo[0] - 0.25) > 1e-3:
        raise RuntimeError('grid not on 0.25° from -90, -180')
    return v


def newest_runs(now):
    t = now.replace(minute=0, second=0, microsecond=0)
    t -= dt.timedelta(hours=t.hour % 12)
    return [((t - dt.timedelta(hours=12 * k)).strftime('%Y%m%d'), (t - dt.timedelta(hours=12 * k)).hour) for k in range(5)]


def build(day, hh, out):
    import numpy as np
    base = dt.datetime.strptime(f'{day}{hh:02d}', '%Y%m%d%H').replace(tzinfo=dt.timezone.utc)
    tmp = out + '.tmp'
    shutil.rmtree(tmp, ignore_errors=True)
    os.makedirs(tmp)
    prev, nbytes, times = None, 0, []
    for k, s in enumerate(STEPS):
        rg = ranges(day, hh, s)
        t = field(get(run_path(day, hh, s) + '.grib2', rg['2t'])) - 273.15
        tc = np.where(np.isfinite(t), np.clip(np.round((t + 60) * 2), 0, 254), 255).astype('u1')
        tp = field(get(run_path(day, hh, s) + '.grib2', rg['tp']))   # metres accumulated since the run start
        files = {f't{k:02d}.bin': tc}
        for par, nm in (('10u', 'u'), ('10v', 'v')):
            w = field(get(run_path(day, hh, s) + '.grib2', rg[par]))
            files[f'{nm}{k:02d}.bin'] = np.where(np.isfinite(w), np.clip(np.round(w * 2) + 127, 0, 254), 255).astype('u1')
        if prev is not None:
            rate = np.clip((tp - prev) * 1000 / (s - STEPS[k - 1]), 0, None)
            rc = np.where(np.isfinite(rate), np.clip(np.round(40 * np.sqrt(rate)), 0, 254), 255).astype('u1')
            files[f'r{k:02d}.bin'] = rc
        prev = tp
        for name, a in files.items():
            b = zlib.compress(a.tobytes(), 9)
            nbytes += len(b)
            with open(os.path.join(tmp, name), 'wb') as f:
                f.write(b)
        times.append(int((base + dt.timedelta(hours=s)).timestamp() * 1000))
    shutil.rmtree(out, ignore_errors=True)
    os.replace(tmp, out)
    return times, nbytes


def main():
    now = dt.datetime.now(dt.timezone.utc)
    lp = os.path.join(DATA, 'latest.json')
    try:
        with open(lp) as f:
            L = json.load(f)
    except Exception:   # noqa: BLE001
        L = {}
    have = (L.get('wx') or {}).get('run')
    wdir = os.path.join(DATA, 'w')
    for day, hh in newest_runs(now):
        run = f'{day}{hh:02d}'
        if have == run and os.path.isdir(os.path.join(wdir, run)) and (L.get('wx') or {}).get('wind'):
            print(f'ECMWF weather: run {run} is the newest complete one already built')
            break
        try:
            ranges(day, hh, STEPS[-1])   # complete: its last step is published
        except Exception:   # noqa: BLE001
            continue
        err = need_pygrib()
        if err:
            warn(f'pygrib could not be installed: {err}')
            break
        try:
            t0 = time.time()
            times, nbytes = build(day, hh, os.path.join(wdir, run))
        except Exception as e:   # noqa: BLE001
            warn(f'run {run} not built: {e}')
            break
        for d in os.listdir(wdir):
            if d != run:
                shutil.rmtree(os.path.join(wdir, d), ignore_errors=True)
        # latest.json is read again: other steps may have written it meanwhile
        try:
            with open(lp) as f:
                L = json.load(f)
        except Exception:   # noqa: BLE001
            L = {}
        L['wx'] = {'name': 'ECMWF IFS', 'run': run, 'built': int(time.time() * 1000), 'times': times, 'dir': f'w/{run}/',
                   'grid': {'lat0': -90, 'dlat': 0.25, 'ny': NY, 'lon0': -180, 'dlon': 0.25, 'nx': NX},
                   'enc': {'t': 'code/2-60 °C', 'r': '(code/40)^2 mm/h over the 3 h ending at the step', 'u': '(code-127)/2 m/s', 'v': '(code-127)/2 m/s'}, 'wind': True,
                   'source': 'ECMWF IFS HRES open data (CC BY 4.0): 2-m temperature, total precipitation and 10-m wind at 0.25°, every 3 h to 144 h'}
        with open(lp + '.tmp', 'w') as f:
            json.dump(L, f, separators=(',', ':'))
        os.replace(lp + '.tmp', lp)
        print(f'ECMWF weather: run {run}, {len(times)} steps to {STEPS[-1]} h, {nbytes / 1e6:.1f} MB, {time.time() - t0:.0f} s')
        break
    # an old run must not stand in for the forecast
    w = L.get('wx')
    if w and (now - dt.datetime.strptime(w['run'], '%Y%m%d%H').replace(tzinfo=dt.timezone.utc)).total_seconds() / 3600 > MAX_AGE_H:
        warn(f'newest run {w["run"]} is too old: weather layers taken off the page')
        del L['wx']
        with open(lp, 'w') as f:
            json.dump(L, f, separators=(',', ':'))


if __name__ == '__main__':
    main()
    sys.exit(0)
