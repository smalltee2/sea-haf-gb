"""Daily VIIRS aerosol optical depth on the fine grid of the 9-km downscaling (scripts/grid.mjs: 1/12 deg x 0.3125/3 deg,
2163 x 3456 cells, row 0 southernmost; fine cell J, I has its centre at latitude -90 + (J - 1)/12, longitude -180 + (I - 1) *
0.3125/3), a candidate input of the downscaling (scripts/fit_downscale.mjs keeps it only if its test gains).

Source: NOAA JPSS Enterprise aerosol product JRR-AOD (v3), granules of NOAA-20 (and NOAA-21) on the NOAA Open Data
Dissemination buckets of AWS (noaa-nesdis-n20-pds, noaa-nesdis-n21-pds; public, no key). AOD550 is kept where QCAll is 0 or 1
(high or medium quality); the day's value of a fine cell is the mean of all kept pixels of the UTC day.
Writes <out>/aod-YYYYMMDD.bin: zlib deflate of uint8 codes, round(50 x AOD) (0-254, 254 = 5.08 or more), 255 = no value.
Run: python3 scripts/viirs_aod.py <out folder> [YYYY-MM-DD (default: yesterday UTC)] [sats, default j01,n21]
"""
import concurrent.futures as cf, datetime as dt, io, os, re, sys, time, urllib.parse, urllib.request, zlib
import numpy as np, h5py

NY, NX, DLAT, DLON = 721 * 3, 1152 * 3, 1 / 12, 0.3125 / 3
BUCKET = {'j01': 'noaa-nesdis-n20-pds', 'n21': 'noaa-nesdis-n21-pds'}


def log(m):
    print(time.strftime('%H:%M:%S'), m, flush=True)


def get(url, rng=None, tries=4):
    req = urllib.request.Request(url, headers={'User-Agent': 'sea-haf-gb', **({'Range': f'bytes=0-{rng}'} if rng else {})})
    for i in range(tries):
        try:
            with urllib.request.urlopen(req, timeout=120) as r:
                return r.read()
        except Exception as e:  # noqa: BLE001
            err = e
            time.sleep(3 * (i + 1))
    raise err


def keys(bucket, day):
    out, tok = [], ''
    while True:
        x = get(f'https://{bucket}.s3.amazonaws.com/?list-type=2&prefix=VIIRS-JRR-AOD/{day:%Y/%m/%d}/{tok}').decode()
        for c in re.findall(r'<Contents>(.*?)</Contents>', x, re.S):
            out.append((re.search(r'<Key>([^<]+)', c).group(1), int(re.search(r'<Size>(\d+)', c).group(1))))
        m = re.search(r'<NextContinuationToken>([^<]+)', x)
        if not m:
            return out
        tok = '&continuation-token=' + urllib.parse.quote(m.group(1))


class RangeFile(io.RawIOBase):
    """a granule read with HTTP range requests in blocks of 4 MB: h5py then fetches only the blocks of the four variables
    used (about a fifth of a daytime granule of 80-110 MB)"""
    def __init__(self, url, size, blk=4 << 20):
        self.url, self.size, self.blk, self.pos, self.cache, self.got = url, size, blk, 0, {}, 0

    def readable(self):
        return True

    def seekable(self):
        return True

    def seek(self, off, whence=0):
        self.pos = {0: off, 1: self.pos + off, 2: self.size + off}[whence]
        return self.pos

    def tell(self):
        return self.pos

    def _block(self, i):
        if i not in self.cache:
            a = i * self.blk
            req = urllib.request.Request(self.url, headers={'User-Agent': 'sea-haf-gb', 'Range': f'bytes={a}-{min(self.size, a + self.blk) - 1}'})
            for t in range(4):
                try:
                    with urllib.request.urlopen(req, timeout=120) as r:
                        self.cache[i] = r.read()
                    break
                except Exception:  # noqa: BLE001
                    if t == 3:
                        raise
                    time.sleep(3 * (t + 1))
            self.got += len(self.cache[i])
        return self.cache[i]

    def readinto(self, buf):
        n, out, p = min(len(buf), self.size - self.pos), bytearray(), self.pos
        while len(out) < n:
            i = p // self.blk
            d = self._block(i)
            t = d[p - i * self.blk:p - i * self.blk + n - len(out)]
            out += t
            p += len(t)
        buf[:n] = out
        self.pos = p
        return n


def granule(bucket, key, size):
    """(flat fine-cell index, AOD) of the kept pixels of one granule; night granules are skipped from their header"""
    url = f'https://{bucket}.s3.amazonaws.com/{key}'
    head = get(url, 65535).decode('latin1')
    m = re.search(r'day_night_data_flag[^a-z]{0,40}(day|night|both)', head)
    if m and m.group(1) == 'night':
        return None
    rf = RangeFile(url, size)
    with h5py.File(io.BufferedReader(rf, 1 << 20), 'r') as f:
        a, q = f['AOD550'][:], f['QCAll'][:]
        ok = (q >= 0) & (q <= 1) & (a > -0.05) & (a < 5.5)
        if not ok.any():
            return None
        la, lo = f['Latitude'][:][ok], f['Longitude'][:][ok]
    J = np.clip(np.rint((la + 90) / DLAT).astype(np.int64) + 1, 0, NY - 1)
    I = (np.rint(((lo + 180) % 360) / DLON).astype(np.int64) + 1) % NX
    return J * NX + I, np.maximum(a[ok], 0).astype(np.float64), rf.got


def main():
    out = sys.argv[1]
    day = dt.date.fromisoformat(sys.argv[2]) if len(sys.argv) > 2 and sys.argv[2] else dt.datetime.utcnow().date() - dt.timedelta(days=1)
    sats = (sys.argv[3] if len(sys.argv) > 3 else 'j01,n21').split(',')
    os.makedirs(out, exist_ok=True)
    s, n = np.zeros(NY * NX), np.zeros(NY * NX)
    t0, done, used, mb, failed = time.time(), 0, 0, 0, 0
    for sat in sats:
        b = BUCKET[sat]
        ks = keys(b, day)
        if os.environ.get('AOD_MAX'):   # tests: a slice of the day
            ks = ks[300:300 + int(os.environ['AOD_MAX'])]
        log(f'{sat}: {len(ks)} granules on {day}')
        with cf.ThreadPoolExecutor(32) as ex:
            futs = [ex.submit(granule, b, k, sz) for k, sz in ks]
            for fu in cf.as_completed(futs):
                done += 1
                try:
                    r = fu.result()
                except Exception as e:  # noqa: BLE001
                    log(f'granule failed: {e}')
                    failed += 1
                    continue
                if r is None:
                    continue
                used += 1
                mb += r[2] / 1e6
                s += np.bincount(r[0], weights=r[1], minlength=NY * NX)
                n += np.bincount(r[0], minlength=NY * NX)
    # no file for a day without data: aod.yml copies every file in <out> to the branch with the next day built, and a day on
    # the branch is never built again
    if used == 0:
        sys.exit(f'no granule could be read ({done} listed)')
    m = np.where(n > 0, s / np.maximum(n, 1), np.nan)
    code = np.where(np.isnan(m), 255, np.clip(np.rint(m * 50), 0, 254)).astype(np.uint8)
    path = os.path.join(out, f'aod-{day:%Y%m%d}.bin')
    with open(path, 'wb') as f:
        f.write(zlib.compress(code.tobytes(), 9))
    cov = (n > 0).mean()
    log(f'aod {day}: {used} of {done} granules read ({mb / 1e3:.2f} GB fetched; {failed} failed, the others are night or hold no '
        f'kept pixel), {cov * 100:.1f}% of the fine cells, mean AOD {np.nanmean(m):.3f}, {os.path.getsize(path) / 1e6:.1f} MB, '
        f'{time.time() - t0:.0f} s')
    # a day with granules that could not be read has gaps and, once on the branch, is not built again: say so
    if failed and os.environ.get('GITHUB_ACTIONS'):
        print(f'::warning title=AOD::{day}: {failed} of {done} granules could not be read; the file of this day has gaps')


if __name__ == '__main__':
    main()
