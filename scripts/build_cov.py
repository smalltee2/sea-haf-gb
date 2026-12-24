"""Static covariates of the 9-km downscaling, on the fine grid of scripts/grid.mjs (3 x 3 cells in each GEOS-FP cell:
1/12 deg in latitude, 0.3125/3 deg in longitude; fine cell J, I has its centre at latitude -90 + (J - 1)/12 and longitude
-180 + (I - 1) * 0.3125/3; 2163 x 3456 cells). Built once by .github/workflows/static.yml and committed to data/static/.

  pop    GHS-POP R2023A, epoch 2020, 30 arc-seconds (European Commission JRC, CC BY 4.0): people per km2 in the fine cell,
         coded round(25 * ln(1 + density)) in one byte (255 = 27 000 per km2 or more)
  elev   ETOPO 2022, 60 arc-seconds, surface elevation (NOAA NCEI, public domain): mean metres in the fine cell, coded m + 500
         in two bytes (little-endian); the sea floor is kept down to -500 m (code 0: deeper cells are stored as -500 m; it says
         "sea" to the downscaling: no population, no lights; scripts/downscale.mjs reads every cell below sea level as 0 km)
  light  VIIRS Black Marble, night lights 2016 (NASA, from the GIBS WMS; a picture, not radiance): mean brightness 0-255

Each layer is written as data/static/cov-<name>.bin (zlib deflate of the row-major array, row 0 = southernmost), with
data/static/cov.json (grid, codes, sources, date) and data/static/cov-<name>.png (a small preview).
Run: python3 scripts/build_cov.py   (needs numpy, rasterio, netCDF4, Pillow; downloads about 1 GB)
"""
import io, json, os, sys, time, urllib.request, zipfile, zlib
import numpy as np

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'data', 'static')
TMP = os.environ.get('RUNNER_TEMP', '/tmp')
NY, NX, DLAT, DLON = 721 * 3, 1152 * 3, 1 / 12, 0.3125 / 3
GHS = ('https://jeodpp.jrc.ec.europa.eu/ftp/jrc-opendata/GHSL/GHS_POP_GLOBE_R2023A/GHS_POP_E2020_GLOBE_R2023A_4326_30ss/V1-0/'
       'GHS_POP_E2020_GLOBE_R2023A_4326_30ss_V1_0.zip')
ETOPO = 'https://www.ngdc.noaa.gov/thredds/fileServer/global/ETOPO2022/60s/60s_surface_elev_netcdf/ETOPO_2022_v1_60s_N90W180_surface.nc'
GIBS = 'https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi'


def log(m):
    print(time.strftime('%H:%M:%S'), m, flush=True)


def download(url, path):
    if os.path.exists(path) and os.path.getsize(path) > 0:
        return path
    for i in range(3):
        try:
            req = urllib.request.Request(url, headers={'User-Agent': 'sea-haf-gb'})
            with urllib.request.urlopen(req, timeout=600) as r, open(path + '.part', 'wb') as f:
                while True:
                    b = r.read(1 << 22)
                    if not b:
                        break
                    f.write(b)
            os.replace(path + '.part', path)
            log(f'downloaded {url} ({os.path.getsize(path) / 1e6:.0f} MB)')
            return path
        except Exception as e:  # noqa: BLE001
            log(f'download failed ({e}), try {i + 1}')
            time.sleep(20 * (i + 1))
    raise SystemExit(f'cannot download {url}')


def fine_index(lat, lon):
    """fine row and column of points (arrays of degrees)"""
    J = np.rint((lat + 90) / DLAT).astype(np.int64) + 1
    I = (np.rint((((lon + 180) % 360)) / DLON).astype(np.int64) + 1) % NX
    return np.clip(J, 0, NY - 1), I


def cell_area_km2():
    lat = -90 + (np.arange(NY) - 1) * DLAT
    return (DLAT * 111.32) * (DLON * 111.32 * np.cos(np.radians(np.clip(lat, -89.99, 89.99))))


def build_pop():
    import rasterio
    z = download(GHS, os.path.join(TMP, 'ghs_pop.zip'))
    with zipfile.ZipFile(z) as zf:
        name = next(n for n in zf.namelist() if n.lower().endswith('.tif'))
        tif = os.path.join(TMP, os.path.basename(name))
        if not os.path.exists(tif):
            zf.extract(name, TMP)
            os.replace(os.path.join(TMP, name), tif)
    total = np.zeros(NY * NX)
    with rasterio.open(tif) as src:
        T, nodata = src.transform, src.nodata
        log(f'GHS-POP {src.width} x {src.height}, transform {tuple(T)[:6]}')
        cols = np.arange(src.width)
        lon = T.c + (cols + 0.5) * T.a
        for r0 in range(0, src.height, 400):
            h = min(400, src.height - r0)
            a = src.read(1, window=((r0, r0 + h), (0, src.width))).astype(np.float64)
            if nodata is not None:
                a[a == nodata] = 0
            a[~np.isfinite(a) | (a < 0)] = 0
            lat = T.f + (np.arange(r0, r0 + h) + 0.5) * T.e
            J, I = fine_index(np.repeat(lat, src.width), np.tile(lon, h))
            total += np.bincount(J * NX + I, weights=a.ravel(), minlength=NY * NX)
    dens = total.reshape(NY, NX) / cell_area_km2()[:, None]
    log(f'population {total.sum() / 1e9:.2f} billion; densest fine cell {dens.max():.0f} per km2')
    return np.clip(np.rint(25 * np.log1p(dens)), 0, 255).astype(np.uint8)


def build_elev():
    from netCDF4 import Dataset
    nc = download(ETOPO, os.path.join(TMP, 'etopo60s.nc'))
    s = np.zeros(NY * NX)
    n = np.zeros(NY * NX)
    with Dataset(nc) as d:
        lat, lon, z = d.variables['lat'][:], d.variables['lon'][:], d.variables['z']
        log(f'ETOPO {len(lon)} x {len(lat)}')
        for r0 in range(0, len(lat), 600):
            r1 = min(len(lat), r0 + 600)
            a = np.asarray(z[r0:r1, :], dtype=np.float64)
            J, I = fine_index(np.repeat(np.asarray(lat[r0:r1]), len(lon)), np.tile(np.asarray(lon), r1 - r0))
            k = J * NX + I
            s += np.bincount(k, weights=a.ravel(), minlength=NY * NX)
            n += np.bincount(k, minlength=NY * NX)
    m = np.where(n > 0, s / np.maximum(n, 1), 0).reshape(NY, NX)
    log(f'elevation {m.min():.0f} to {m.max():.0f} m')
    return np.clip(np.rint(m + 500), 0, 65535).astype(np.uint16)


def build_light():
    from PIL import Image
    W = H = 1800   # 90 deg per request: 0.05 deg per pixel, finer than the fine grid
    s = np.zeros(NY * NX)
    n = np.zeros(NY * NX)
    for layer in ('VIIRS_Black_Marble', 'VIIRS_CityLights_2012'):
        try:
            for la in (-90, 0):
                for lo in (-180, -90, 0, 90):
                    q = (f'{GIBS}?SERVICE=WMS&REQUEST=GetMap&VERSION=1.1.1&LAYERS={layer}&STYLES=&SRS=EPSG:4326'
                         f'&BBOX={lo},{la},{lo + 90},{la + 90}&WIDTH={W}&HEIGHT={H}&FORMAT=image/png')
                    req = urllib.request.Request(q, headers={'User-Agent': 'sea-haf-gb'})
                    with urllib.request.urlopen(req, timeout=300) as r:
                        b = r.read()
                    if not b.startswith(b'\x89PNG'):
                        raise RuntimeError(b[:200].decode('latin1'))
                    im = np.asarray(Image.open(io.BytesIO(b)).convert('L'), dtype=np.float64)
                    lat = la + 90 - (np.arange(H) + 0.5) * (90 / H)
                    lon = lo + (np.arange(W) + 0.5) * (90 / W)
                    J, I = fine_index(np.repeat(lat, W), np.tile(lon, H))
                    k = J * NX + I
                    s += np.bincount(k, weights=im.ravel(), minlength=NY * NX)
                    n += np.bincount(k, minlength=NY * NX)
            log(f'night lights from {layer}')
            m = np.where(n > 0, s / np.maximum(n, 1), 0).reshape(NY, NX)
            return np.clip(np.rint(m), 0, 255).astype(np.uint8), layer
        except Exception as e:  # noqa: BLE001
            log(f'{layer} failed: {e}')
            s[:] = 0
            n[:] = 0
    raise SystemExit('no night-light layer could be read')


def save(name, arr, scale=None):
    with open(os.path.join(OUT, f'cov-{name}.bin'), 'wb') as f:
        f.write(zlib.compress(arr.astype(arr.dtype.newbyteorder('<')).tobytes(), 9))
    from PIL import Image
    v = arr.astype(np.float64)[::-6, ::6]   # north up, every 6th cell
    v = np.clip((v - v.min()) / max(1e-9, (scale or v.max()) - v.min()) * 255, 0, 255).astype(np.uint8)
    Image.fromarray(v).save(os.path.join(OUT, f'cov-{name}.png'))


def main():
    os.makedirs(OUT, exist_ok=True)
    pop = build_pop()
    save('pop', pop)
    elev = build_elev()
    save('elev', elev, scale=5500)
    light, layer = build_light()
    save('light', light)
    meta = {'grid': {'ny': NY, 'nx': NX, 'lat0': -90 - DLAT, 'dlat': DLAT, 'lon0': -180 - DLON, 'dlon': DLON, 'rows': 'south to north'},
            'layers': {'pop': {'type': 'uint8', 'code': 'round(25 * ln(1 + people per km2))',
                               'source': 'GHS-POP R2023A, epoch 2020, 30 arcsec (European Commission JRC), CC BY 4.0'},
                       'elev': {'type': 'uint16le', 'code': 'metres + 500 (mean of the cell, sea floor included)',
                                'source': 'ETOPO 2022 v1, 60 arcsec, surface elevation (NOAA NCEI)'},
                       'light': {'type': 'uint8', 'code': 'mean brightness 0-255 of the picture',
                                 'source': f'NASA GIBS {layer} (VIIRS night lights)'}},
            'built': time.strftime('%Y-%m-%d')}
    with open(os.path.join(OUT, 'cov.json'), 'w') as f:
        json.dump(meta, f, indent=1)
    log('done')


if __name__ == '__main__':
    sys.exit(main())
