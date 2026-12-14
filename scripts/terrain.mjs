// Terrain of the 9-km weather layers (owner, 14 Dec 2026: temperature, rain and wind at 9 km by the terrain). The page takes the
// ECMWF 0.25° value interpolated to each fine cell and adjusts it with the MicroMet terrain relations (Liston & Elder 2006,
// J. Hydrometeorol. 7, 217–234), so the 9-km layers show valleys, ridges and slopes that the 0.25° grid smooths away:
//   temperature  T + Γ Δz, Γ = −6.5 K/km (the lapse rate SEA-HAF's 0.025° temperature uses)
//   rain         P (1 + χ Δz) / (1 − χ Δz), χ the monthly MicroMet factors (Thornton et al. 1997), |Δz| ≤ 1.8 km
//   wind speed   × (1 + 0.5 Ωs + 0.5 Ωc): Ωs the slope along the wind (up the slope > 0), Ωc the curvature (ridges > 0),
//                each scaled to −0.5..0.5
// Δz is the fine cell's elevation minus the elevation the 0.25° grid sees there (the ETOPO mean of each 0.25° cell, interpolated
// to the fine cell, standing in for the model's own orography). None of this is checked against measurements yet: it is the
// detail of the 9-km grid, a test; the accuracy is a separate part.
// Writes, for each 10° tile with land, <DATA>/ds/z/<ty>_<tx>.bin (deflated Int8 [k][row][col], the layout of ftileRange) with
// k = Δz (code × DZ_STEP m), the slope east and north (code / 127 × slope99) and the curvature (code / 127 × curv99), and
// <DATA>/ds/z.json (the tiles and the scales). Rebuilt only when the covariates of data/static change.
// Run: node scripts/terrain.mjs [--force]  (also called by scripts/downscale.mjs)
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { FGRID, ftileRange } from './grid.mjs';
import { loadCov } from './downscale.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..'), DATA = process.env.GB_DATA || path.join(ROOT, 'data');
const STATIC = process.env.GB_STATIC || path.join(ROOT, 'data', 'static');
export const ZNAMES = ['dz', 'gx', 'gy', 'curv'];
export const DZ_STEP = 25;                       // m per code of Δz (−3175 to +3175 m)
const WG = { lat0: -90, dlat: 0.25, ny: 721, lon0: -180, dlon: 0.25, nx: 1440 };   // the ECMWF open-data grid (scripts/ecmwf_global.py)
const M_DEG = 111320;
const fineLat = J => -90 + (J - 1) * FGRID.dlat, fineLon = I => -180 + (I - 1) * FGRID.dlon;

/** elevation in m on the fine grid (Float32Array) -> { dz, gx, gy, curv } (Float32Array, m and dimensionless) */
export function terrainFields(z, ny = FGRID.ny, nx = FGRID.nx) {
  // the mean elevation of each 0.25° cell, from the fine cells whose centre falls in it
  const s = new Float64Array(WG.ny * WG.nx), c = new Uint32Array(WG.ny * WG.nx);
  for (let J = 0; J < ny; J++) { const j = Math.round((fineLat(J) - WG.lat0) / WG.dlat); if (j < 0 || j >= WG.ny) continue;
    for (let I = 0; I < nx; I++) { const L = ((fineLon(I) + 180) % 360 + 360) % 360 - 180, i = ((Math.round((L - WG.lon0) / WG.dlon) % WG.nx) + WG.nx) % WG.nx;
      s[j * WG.nx + i] += z[J * nx + I]; c[j * WG.nx + i]++; } }
  const zc = new Float32Array(WG.ny * WG.nx); for (let q = 0; q < zc.length; q++) zc[q] = c[q] ? s[q] / c[q] : 0;
  const dz = new Float32Array(ny * nx), gx = new Float32Array(ny * nx), gy = new Float32Array(ny * nx), curv = new Float32Array(ny * nx);
  const at = (J, I) => z[Math.min(ny - 1, Math.max(0, J)) * nx + ((I % nx) + nx) % nx];
  for (let J = 0; J < ny; J++) {
    const la = fineLat(J), fy = (la - WG.lat0) / WG.dlat, j = Math.max(0, Math.min(WG.ny - 2, Math.floor(fy))), wy = Math.min(1, Math.max(0, fy - j));
    const dy = FGRID.dlat * M_DEG, dx = Math.max(1000, FGRID.dlon * M_DEG * Math.cos(la * Math.PI / 180)), dd = Math.hypot(dx, dy);
    for (let I = 0; I < nx; I++) {
      const q = J * nx + I, L = ((fineLon(I) + 180) % 360 + 360) % 360 - 180, fx = (L - WG.lon0) / WG.dlon, i = Math.floor(fx), wx = fx - i;
      const i0 = ((i % WG.nx) + WG.nx) % WG.nx, i1 = (i0 + 1) % WG.nx;
      const b = (zc[j * WG.nx + i0] * (1 - wx) + zc[j * WG.nx + i1] * wx) * (1 - wy) + (zc[(j + 1) * WG.nx + i0] * (1 - wx) + zc[(j + 1) * WG.nx + i1] * wx) * wy;
      const h = z[q]; dz[q] = h - b;
      const e = at(J, I + 1), w = at(J, I - 1), n = at(J + 1, I), so = at(J - 1, I);
      gx[q] = (e - w) / (2 * dx); gy[q] = (n - so) / (2 * dy);
      // MicroMet curvature: the cell against the mean of each opposite pair of neighbours, over the distance between them
      curv[q] = ((h - (w + e) / 2) / (2 * dx) + (h - (so + n) / 2) / (2 * dy) + (h - (at(J - 1, I - 1) + at(J + 1, I + 1)) / 2) / (2 * dd) + (h - (at(J + 1, I - 1) + at(J - 1, I + 1)) / 2) / (2 * dd)) / 4;
    }
  }
  return { dz, gx, gy, curv };
}
/** the 99.9th percentile of |a| over the cells with land (z > 0), every 7th cell */
export function p999(a, z) { const v = []; for (let q = 0; q < a.length; q += 7) if (z[q] > 0) v.push(Math.abs(a[q])); if (!v.length) return 1; v.sort((x, y) => x - y); return v[Math.floor(v.length * 0.999)] || 1; }
/** fields -> Int8 codes (array in ZNAMES order) and the scales */
export function terrainCodes(F, z) {
  const sl = p999(Float32Array.from(F.gx, (g, q) => Math.hypot(g, F.gy[q])), z), cu = p999(F.curv, z), n = F.dz.length;
  const cl = v => Math.max(-127, Math.min(127, Math.round(v)));
  const C = ZNAMES.map(() => new Int8Array(n));
  for (let q = 0; q < n; q++) { if (!(z[q] > 0)) continue;   // sea: no adjustment
    C[0][q] = cl(F.dz[q] / DZ_STEP); C[1][q] = cl(F.gx[q] / sl * 127); C[2][q] = cl(F.gy[q] / sl * 127); C[3][q] = cl(F.curv[q] / cu * 127); }
  return { C, slope99: +sl.toPrecision(4), curv99: +cu.toPrecision(4) };
}
function tileFile(C, ty, tx) {
  const { J0, nr, I0, nc } = ftileRange(ty, tx), out = new Int8Array(C.length * nr * nc); let p = 0, any = false;
  for (const c of C) for (let r = 0; r < nr; r++) for (let q = 0; q < nc; q++) { const v = c[(J0 + r) * FGRID.nx + I0 + q]; out[p++] = v; if (v) any = true; }
  return any ? zlib.deflateSync(Buffer.from(out.buffer), { level: 9 }) : null;
}

export async function buildTerrain(force = false) {
  const meta = JSON.parse(await fs.readFile(path.join(STATIC, 'cov.json'), 'utf8').catch(() => 'null'));
  if (!meta) return console.log('terrain: no covariates in data/static yet');
  const dir = path.join(DATA, 'ds'), old = JSON.parse(await fs.readFile(path.join(dir, 'z.json'), 'utf8').catch(() => 'null')), stamp = String(meta.built);
  if (old && old.cov === stamp && !force) return console.log('terrain: tiles up to date');
  const t0 = Date.now(), cov = await loadCov(STATIC), z = Float32Array.from(cov.elev, v => v * 1000);
  const { C, slope99, curv99 } = terrainCodes(terrainFields(z), z);
  await fs.rm(path.join(dir, 'z'), { recursive: true, force: true }); await fs.mkdir(path.join(dir, 'z'), { recursive: true });
  const tiles = []; let bytes = 0;
  for (let ty = 0; ty < 18; ty++) for (let tx = 0; tx < 36; tx++) { const b = tileFile(C, ty, tx); if (!b) continue;
    await fs.writeFile(path.join(dir, 'z', `${ty}_${tx}.bin`), b); tiles.push(`${ty}_${tx}`); bytes += b.length; }
  await fs.writeFile(path.join(dir, 'z.json'), JSON.stringify({ cov: stamp, built: Date.now(), names: ZNAMES, dzStep: DZ_STEP, slope99, curv99, tiles }));
  console.log(`terrain: ${tiles.length} tiles, ${(bytes / 1e6).toFixed(1)} MB, slope99 ${slope99}, curv99 ${curv99}, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
}
if (import.meta.url === `file://${process.argv[1]}`) buildTerrain(process.argv.includes('--force')).catch(e => { console.log(`terrain: failed: ${e.message}`); if (process.env.GITHUB_ACTIONS) console.log(`::warning title=Terrain::${e.message}`); });
