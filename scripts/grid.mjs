// The global grid of FAH Global and its compact files. Shared by the builder (scripts/geos_global.mjs), the other pipeline
// scripts and the tests; the page (index.html) has its own copy of the grid code (GRID, encode / decode, tileOf, tileCells,
// cellOf, BANDS, bandOf and the detail and downscaling block NGRID ... ftileRange), checked against this file by
// scripts/grid.test.mjs (CLAUDE.md rule 3).
//
// Grid: GEOS-FP's 0.25° × 0.3125° grid read with a stride of 2 in both directions (opendap hyperslab [0:2:720][0:2:1151]):
// 361 rows from 90° S to 90° N every 0.5°, 576 columns from 180° W every 0.625° (about 55 × 70 km at the equator). Rows run
// south to north, columns west to east.
//
// Values: one byte per cell, code = round(8 × √PM2.5), 0–254 (254 ≈ 1008 µg/m³), 255 = missing. The step is 0.12 µg/m³ near
// 0, 0.8 at 10, 1.5 at 35 and 2.5 at 100 µg/m³: finer than the model can be trusted to, and a whole map is 208 kB before deflate.
//
// Files of one run (all zlib-deflated, read in the page with DecompressionStream('deflate')):
//   s<k>.bin   the whole map at time step k (361 × 576 bytes)
//   t/<ty>_<tx>.bin   one 10° × 10° tile with every time step of its cells ([cell][step]), for the chart of a clicked point
import zlib from 'node:zlib';

export const GRID = { lat0: -90, dlat: 0.5, ny: 361, lon0: -180, dlon: 0.625, nx: 576 };
export const TILE = 10;                       // degrees; 18 × 36 tiles
export const MISSING = 255;

export const encode = v => (v >= 0 && Number.isFinite(v) ? Math.min(254, Math.round(8 * Math.sqrt(v))) : MISSING);
export const decode = c => (c === MISSING ? null : (c / 8) ** 2);

/** Tile of a point: [ty, tx] (rows of tiles from 90° S, columns from 180° W). */
export const tileOf = (lat, lon) => {
  const L = ((((lon + 180) % 360) + 360) % 360) - 180;
  return [Math.min(17, Math.max(0, Math.floor((lat + 90) / TILE))), Math.min(35, Math.max(0, Math.floor((L + 180) / TILE)))];
};
/** Grid cells (row j, column i) whose centre lies in tile [ty, tx], in the order the tile file stores them. The north pole row
 *  (90° N) goes to the top row of tiles. */
export function tileCells(ty, tx) {
  const { lat0, dlat, ny, lon0, dlon, nx } = GRID, rows = [], cols = [];
  for (let j = 0; j < ny; j++) { const t = Math.min(17, Math.floor((lat0 + j * dlat + 90) / TILE + 1e-9)); if (t === ty) rows.push(j); }
  for (let i = 0; i < nx; i++) { if (Math.floor((lon0 + i * dlon + 180) / TILE + 1e-9) === tx) cols.push(i); }
  return { rows, cols };
}
/** Nearest grid cell of a point: [j, i]. */
export const cellOf = (lat, lon) => {
  const { lat0, dlat, ny, lon0, dlon, nx } = GRID, L = ((((lon + 180) % 360) + 360) % 360) - 180;
  return [Math.min(ny - 1, Math.max(0, Math.round((lat - lat0) / dlat))), ((Math.round((L - lon0) / dlon) % nx) + nx) % nx];
};

/** fields: array (one per time step) of Float32Array/arrays of µg/m³ on GRID (row-major, south to north).
 *  Returns { steps: [Buffer], tiles: Map 'ty_tx' -> Buffer } (deflated). */
export function buildFiles(fields) {
  const n = GRID.ny * GRID.nx;
  return buildFilesCodes(fields.map(f => { if (f.length !== n) throw new Error(`a field has ${f.length} values, not ${n}`);
    const u = new Uint8Array(n); for (let k = 0; k < n; k++) u[k] = encode(f[k]); return u; }));
}
/** the same from fields already coded (Uint8Array per step on GRID) */
export function buildFilesCodes(codes) {
  const { nx } = GRID;
  const steps = codes.map(u => zlib.deflateSync(u, { level: 9 })), tiles = new Map();
  for (let ty = 0; ty < 18; ty++) for (let tx = 0; tx < 36; tx++) {
    const { rows, cols } = tileCells(ty, tx), out = new Uint8Array(rows.length * cols.length * codes.length); let p = 0;
    for (const j of rows) for (const i of cols) for (const u of codes) out[p++] = u[j * nx + i];
    tiles.set(`${ty}_${tx}`, zlib.deflateSync(out, { level: 9 }));
  }
  return { steps, tiles };
}

// ---- detail: GEOS-FP's own grid (0.25° × 0.3125°, read without the stride) and the downscaling grid of 3 × 3 cells in each of
// its cells (1/12° × 0.3125/3°, about 9 × 11 km at the equator; fine cell J, I has its centre at native cell J/3, I/3 shifted by
// (J mod 3 - 1)/12° in latitude and (I mod 3 - 1)·0.3125/3° in longitude).
export const NGRID = { lat0: -90, dlat: 0.25, ny: 721, lon0: -180, dlon: 0.3125, nx: 1152 };
export const FSUB = 3;
/** native rows and columns of the detail file of tile [ty, tx]: the tile's own cells and one more on each side (columns wrap
 *  around the date line), so that every fine cell of the tile can be interpolated. own: the tile's own native rows. */
export function ntileRange(ty, tx) {
  const own0 = 40 * ty, own1 = Math.min(NGRID.ny - 1, 40 * ty + 39 + (ty === 17 ? 1 : 0));
  const j0 = Math.max(0, own0 - 1), j1 = Math.min(NGRID.ny - 1, own1 + 1), cols = [];
  for (let i = 32 * tx - 1; i <= 32 * tx + 32; i++) cols.push(((i % NGRID.nx) + NGRID.nx) % NGRID.nx);
  return { j0, j1, own0, own1, cols };
}
/** bilinear value at (lat, lon) from a native field get(j, i) (null where a corner is missing) */
export function bilinear(get, lat, lon) {
  const fy = (lat - NGRID.lat0) / NGRID.dlat, L = ((((lon + 180) % 360) + 360) % 360) - 180, fx = (L - NGRID.lon0) / NGRID.dlon;
  const j = Math.max(0, Math.min(NGRID.ny - 2, Math.floor(fy))), i = Math.floor(fx), wy = Math.min(1, Math.max(0, fy - j)), wx = fx - i;
  const i0 = ((i % NGRID.nx) + NGRID.nx) % NGRID.nx, i1 = (i0 + 1) % NGRID.nx;
  const a = get(j, i0), b = get(j, i1), c = get(j + 1, i0), d = get(j + 1, i1);
  if (a == null || b == null || c == null || d == null) return null;
  return (a * (1 - wx) + b * wx) * (1 - wy) + (c * (1 - wx) + d * wx) * wy;
}

// ---- downscaling to the fine grid (scripts/downscale.mjs, scripts/fit_downscale.mjs; the page has a copy of this block)
// value of a fine cell = bilinear(native field at the cell centre) × factor, factor = exp(Σ β_k x_k) kept within 0.5–2, where
// x_k are the cell's sub-grid anomalies (the cell minus the mean of the 7 × 7 fine cells around it) of ln(1 + people per km²),
// surface elevation in km (sea taken as 0), night-light brightness (0–1) and the satellite AOD of the last 10 days (VIIRS;
// a candidate, its β stays 0 unless the fit's test keeps it). β has one set for local day (06–18 h solar time) and one for
// night, fitted on the station pairs. Anomalies are stored as signed bytes: code = round(x × XSCALE[k]).
export const FGRID = { ny: NGRID.ny * FSUB, nx: NGRID.nx * FSUB, dlat: NGRID.dlat / FSUB, dlon: NGRID.dlon / FSUB };
export const XNAMES = ['pop', 'elev', 'light', 'aod'];
export const XSCALE = [16, 100, 127, 100];
export const DSCLIP = [0.5, 2];
/** factor of a fine cell from its anomaly codes x (array of XNAMES.length) and one set of β */
export function dsFactor(x, beta) {
  let s = 0; for (let k = 0; k < XSCALE.length; k++) s += (beta[k] || 0) * (x[k] || 0) / XSCALE[k];
  return Math.min(DSCLIP[1], Math.max(DSCLIP[0], Math.exp(s)));
}
/** local solar day (06–18 h) at time tMs (ms) and longitude lon */
export const isDay = (tMs, lon) => { const h = (((tMs / 3600e3 + lon / 15) % 24) + 24) % 24; return h >= 6 && h < 18; };
/** nearest fine cell of a point: [J, I] */
export const fineOf = (lat, lon) => {
  const L = ((((lon + 180) % 360) + 360) % 360) - 180;
  return [Math.min(FGRID.ny - 1, Math.max(0, Math.round((lat + 90) / FGRID.dlat) + 1)), ((Math.round((L + 180) / FGRID.dlon) + 1) % FGRID.nx + FGRID.nx) % FGRID.nx];
};
/** centre of fine cell [J, I]: [lat, lon] */
export const fineCentre = (J, I) => [-90 + (J - 1) * FGRID.dlat, ((((-180 + (I - 1) * FGRID.dlon) + 180) % 360) + 360) % 360 - 180];
/** fine rows and columns of the anomaly file of tile [ty, tx]: rows J0 .. J0 + nr - 1 (the tile's own native rows × 3), columns
 *  I0 .. I0 + nc - 1; the file holds [k][row][col] signed bytes */
export function ftileRange(ty, tx) {
  const { own0, own1 } = ntileRange(ty, tx);
  return { J0: FSUB * own0, nr: FSUB * (own1 - own0 + 1), I0: FSUB * 32 * tx, nc: FSUB * 32 };
}

// US EPA AQI breakpoints for PM2.5 (2024 revision; 24-h means, µg/m³): the page colours the hourly model values and the stations'
// latest hourly values with them, and says so. key, upper bound, colour, English, Thai.
export const BANDS = [
  ['good', 9.0, '#00e400', 'Good', 'ดี'],
  ['moderate', 35.4, '#ffff00', 'Moderate', 'ปานกลาง'],
  ['usg', 55.4, '#ff7e00', 'Unhealthy for sensitive groups', 'มีผลต่อกลุ่มเสี่ยง'],
  ['unhealthy', 125.4, '#ff0000', 'Unhealthy', 'มีผลต่อสุขภาพ'],
  ['vunhealthy', 225.4, '#8f3f97', 'Very unhealthy', 'มีผลต่อสุขภาพมาก'],
  ['hazardous', Infinity, '#7e0023', 'Hazardous', 'อันตราย'],
];
// values are compared on one decimal, as the breakpoints are written (9.0 is still good, 9.1 moderate)
export const bandOf = v => BANDS.find(b => Math.round(v * 10) / 10 <= b[1]);
