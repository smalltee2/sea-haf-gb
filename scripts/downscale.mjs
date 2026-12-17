// Sub-grid anomalies of the 9-km downscaling (see the downscaling block of scripts/grid.mjs): reads the static covariates of
// data/static (scripts/build_cov.py) and writes, for each 10° tile with land, the anomaly codes of its fine cells to
// <DATA>/ds/x/<ty>_<tx>.bin (deflated Int8 [k][row][col], the layout of ftileRange) and <DATA>/ds/x.json (the list of tiles).
// The static layers depend only on data/static; the AOD layer (VIIRS, the 10 days before today, from the folder GB_AOD) changes
// once a day, so the tiles are rebuilt when either changes (in the hourly workflow in every run: the step runs after the data
// cache is saved, so data/ds/x is never restored). The page multiplies the bilinear GEOS-FP value by exp(Σ β x) with the β of
// <DATA>/ds/fit.json (scripts/fit_downscale.mjs); a tile without a file has factor 1 (sea, ice).
// Run: node scripts/downscale.mjs [--force]
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { FGRID, XNAMES, XSCALE, ftileRange, fineOf } from './grid.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..'), DATA = process.env.GB_DATA || path.join(ROOT, 'data');
const STATIC = process.env.GB_STATIC || path.join(ROOT, 'data', 'static');
// the Black Marble picture shows the ground too (deserts about 40, ice about 50 of 255, dark sea about 6): brightness up to
// LIGHT0 is taken as ground, not lights, so that coasts, deserts and ice do not read as towns
export const LIGHT0 = 60;
export const BOX = 7;   // fine cells (about 60 × 75 km at the equator): about the area GEOS-FP's own cells and interpolation smooth over

/** covariates in physical units on the fine grid: { pop: ln(1 + people/km²), elev: km (sea 0), light: 0–1 above the ground's own brightness } (Float32Array) */
export async function loadCov(dir = STATIC) {
  const n = FGRID.ny * FGRID.nx, rd = async f => zlib.inflateSync(await fs.readFile(path.join(dir, `cov-${f}.bin`)));
  const p = await rd('pop'), e = await rd('elev'), l = await rd('light');
  if (p.length !== n || e.length !== 2 * n || l.length !== n) throw new Error('covariate files do not match the fine grid');
  const pop = new Float32Array(n), elev = new Float32Array(n), light = new Float32Array(n);
  for (let k = 0; k < n; k++) { pop[k] = p[k] / 25; elev[k] = Math.max(0, e.readUInt16LE(2 * k) - 500) / 1000; light[k] = Math.max(0, l[k] - LIGHT0) / (255 - LIGHT0); }
  return { pop, elev, light };
}

/** a - mean of the BOX × BOX cells around each cell (columns wrap around the date line, rows are cut at the poles) */
export function anomaly(a, ny = FGRID.ny, nx = FGRID.nx, box = BOX) {
  const h = box >> 1, tmp = new Float32Array(ny * nx), out = new Float32Array(ny * nx), col = new Float64Array(ny);
  for (let J = 0; J < ny; J++) {            // along rows: running sum with wrap
    const r = J * nx; let s = 0;
    for (let d = -h; d <= h; d++) s += a[r + ((d % nx) + nx) % nx];
    for (let I = 0; I < nx; I++) { tmp[r + I] = s / box; s += a[r + (I + h + 1) % nx] - a[r + ((I - h) % nx + nx) % nx]; }
  }
  for (let I = 0; I < nx; I++) {            // along columns: cut at the edges
    for (let J = 0; J < ny; J++) col[J] = tmp[J * nx + I];
    let s = 0, c = 0; for (let J = 0; J <= Math.min(ny - 1, h); J++) { s += col[J]; c++; }
    for (let J = 0; J < ny; J++) {
      out[J * nx + I] = a[J * nx + I] - s / c;
      const add = J + h + 1, del = J - h; if (add < ny) { s += col[add]; c++; } if (del >= 0) { s -= col[del]; c--; }
    }
  }
  return out;
}

/** the same for a field with gaps (NaN): the mean is over the cells with a value, and a cell without one, or with fewer than
 *  a fifth of its box covered, has anomaly 0 */
export function anomalyGaps(a, ny = FGRID.ny, nx = FGRID.nx) {
  const n = a.length, v = new Float32Array(n), w = new Float32Array(n);
  for (let q = 0; q < n; q++) if (a[q] === a[q]) { v[q] = a[q]; w[q] = 1; }
  const av = anomaly(v, ny, nx), aw = anomaly(w, ny, nx), out = new Float32Array(n);
  for (let q = 0; q < n; q++) { if (!w[q]) continue; const mw = w[q] - aw[q]; if (mw < 0.2) continue; out[q] = a[q] - (v[q] - av[q]) / mw; }
  return out;
}
const codes = (x, k) => { const c = new Int8Array(x.length); for (let q = 0; q < x.length; q++) c[q] = Math.max(-127, Math.min(127, Math.round(x[q] * XSCALE[k]))); return c; };
/** anomaly codes on the whole fine grid: array of Int8Array (one per XNAMES); cov.aod (with gaps) may be missing: zeros */
export function anomalyCodes(cov) {
  return XNAMES.map((name, k) => (name === 'aod' ? (cov.aod ? codes(anomalyGaps(cov.aod), k) : new Int8Array(FGRID.ny * FGRID.nx)) : codes(anomaly(cov[name]), k)));
}
/** codes of the AOD layer only (the static layers do not change from day to day) */
export const aodCodes = aod => (aod ? codes(anomalyGaps(aod), XNAMES.indexOf('aod')) : null);

// ---- VIIRS AOD (scripts/viirs_aod.py, files aod-YYYYMMDD.bin on the branch "history"): the mean of the AOD_DAYS days before a
// day, so that a forecast can use it (the day itself is not complete when the forecast is made)
export const AOD_DAYS = 10;
const ymd = t => new Date(t).toISOString().slice(0, 10).replace(/-/g, '');
/** mean AOD of the AOD_DAYS days before `day` (ms of any time in that UTC day), NaN where no day had a value; null without files */
export async function aodComposite(dir, day) {
  if (!dir) return null; const n = FGRID.ny * FGRID.nx, s = new Float32Array(n), c = new Uint8Array(n); let used = 0;
  const d0 = Math.floor(day / 864e5) * 864e5;
  for (let d = 1; d <= AOD_DAYS; d++) {
    const b = await fs.readFile(path.join(dir, `aod-${ymd(d0 - d * 864e5)}.bin`)).catch(() => null); if (!b) continue;
    const u = zlib.inflateSync(b); if (u.length !== n) continue; used++;
    for (let q = 0; q < n; q++) if (u[q] !== 255) { s[q] += u[q] / 50; c[q]++; }
  }
  if (!used) return null;
  for (let q = 0; q < n; q++) s[q] = c[q] ? s[q] / c[q] : NaN;
  s.days = used; return s;
}
/** anomaly codes at a point */
export const xAt = (X, lat, lon) => { const [J, I] = fineOf(lat, lon), q = J * FGRID.nx + I; return X.map(c => c[q]); };

/** tile file of [ty, tx] (Buffer, deflated) or null when every code is 0 */
export function tileFile(X, ty, tx) {
  const { J0, nr, I0, nc } = ftileRange(ty, tx), out = new Int8Array(X.length * nr * nc); let p = 0, any = false;
  for (const c of X) for (let r = 0; r < nr; r++) for (let q = 0; q < nc; q++) { const v = c[(J0 + r) * FGRID.nx + I0 + q]; out[p++] = v; if (v) any = true; }
  return any ? zlib.deflateSync(Buffer.from(out.buffer), { level: 9 }) : null;
}

async function main() {
  // the terrain of the 9-km weather layers (scripts/terrain.mjs; static, rebuilt only when data/static changes)
  await (await import('./terrain.mjs')).buildTerrain().catch(e => console.log(`terrain: failed: ${e.message}`));
  const meta = JSON.parse(await fs.readFile(path.join(STATIC, 'cov.json'), 'utf8').catch(() => 'null'));
  if (!meta) return console.log('downscale: no covariates in data/static yet (run the "Static covariates" workflow)');
  const dir = path.join(DATA, 'ds'), old = JSON.parse(await fs.readFile(path.join(dir, 'x.json'), 'utf8').catch(() => 'null'));
  const aodDir = process.env.GB_AOD || '', aodFiles = (await fs.readdir(aodDir || '.').catch(() => [])).filter(f => /^aod-\d{8}\.bin$/.test(f)).sort();
  const stamp = (meta.built || JSON.stringify(meta).length) + '|' + (aodDir && aodFiles.length ? aodFiles.at(-1) + '|' + ymd(Date.now()) : 'no aod');
  if (old && old.cov === stamp && !process.argv.includes('--force')) return console.log('downscale: anomaly tiles up to date');
  const t0 = Date.now(), cov = await loadCov(); cov.aod = await aodComposite(aodDir, Date.now()); const X = anomalyCodes(cov);
  await fs.rm(path.join(dir, 'x'), { recursive: true, force: true }); await fs.mkdir(path.join(dir, 'x'), { recursive: true });
  const tiles = []; let bytes = 0;
  for (let ty = 0; ty < 18; ty++) for (let tx = 0; tx < 36; tx++) {
    const b = tileFile(X, ty, tx); if (!b) continue;
    await fs.writeFile(path.join(dir, 'x', `${ty}_${tx}.bin`), b); tiles.push(`${ty}_${tx}`); bytes += b.length;
  }
  await fs.writeFile(path.join(dir, 'x.json'), JSON.stringify({ cov: stamp, built: Date.now(), box: BOX, names: XNAMES, scale: XSCALE, aodDays: cov.aod ? cov.aod.days : 0, tiles }));
  console.log(`downscale: ${tiles.length} anomaly tiles (AOD of ${cov.aod ? cov.aod.days : 0} days), ${(bytes / 1e6).toFixed(1)} MB, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
}
if (import.meta.url === `file://${process.argv[1]}`) main().catch(e => { console.log(`downscale: failed: ${e.message}`); if (process.env.GITHUB_ACTIONS) console.log(`::warning title=Downscale::${e.message}`); });
