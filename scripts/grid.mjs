// The global grid of SEA-HAF GB and its compact files. Shared by the builder (scripts/geos_global.mjs) and the tests; the page
// (index.html) has its own copy of decode(), tileOf() and tileCells(), checked against this file by scripts/grid.test.mjs.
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
  const { ny, nx } = GRID, n = ny * nx, codes = fields.map(f => { if (f.length !== n) throw new Error(`a field has ${f.length} values, not ${n}`);
    const u = new Uint8Array(n); for (let k = 0; k < n; k++) u[k] = encode(f[k]); return u; });
  const steps = codes.map(u => zlib.deflateSync(u, { level: 9 })), tiles = new Map();
  for (let ty = 0; ty < 18; ty++) for (let tx = 0; tx < 36; tx++) {
    const { rows, cols } = tileCells(ty, tx), out = new Uint8Array(rows.length * cols.length * codes.length); let p = 0;
    for (const j of rows) for (const i of cols) for (const u of codes) out[p++] = u[j * nx + i];
    tiles.set(`${ty}_${tx}`, zlib.deflateSync(out, { level: 9 }));
  }
  return { steps, tiles };
}

// US EPA AQI breakpoints for PM2.5 (2024 revision; 24-h means, µg/m³): the page colours the 3-h model means and the stations'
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
