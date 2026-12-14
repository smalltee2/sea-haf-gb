// Local preview only (never run in the workflow): writes a made-up global PM2.5 field in the layout of a real run to
// <GB_DATA or ./data>, so the page can be tried without the GEOS-FP server. The values are invented smooth plumes, not a forecast.
// Run: node scripts/demo.mjs && npx serve .  (or any static server from the repository folder)
import { GRID } from './grid.mjs';
import { writeRun } from './geos_global.mjs';
import path from 'node:path';
const DATA = process.env.GB_DATA || path.join(path.resolve(path.dirname(new URL(import.meta.url).pathname), '..'), 'data');
const plumes = [[25, 80, 60, 14], [20, 100, 45, 8], [35, 115, 70, 10], [20, 10, 50, 18], [0, 20, 30, 10], [-5, -60, 25, 12], [45, -100, 8, 20], [50, 15, 12, 12]];
const t0 = Math.floor(Date.now() / 864e5) * 864e5 - 2 * 3600e3, times = [], fields = [];   // hourly, from 22 UTC the day before, as a real run
for (let k = 0; k < 123; k++) { times.push(t0 + k * 3600e3); const f = new Float32Array(GRID.ny * GRID.nx);
  for (let j = 0; j < GRID.ny; j++) for (let i = 0; i < GRID.nx; i++) { const lat = -90 + 0.5 * j, lon = -180 + 0.625 * i; let v = 3 + 4 * Math.cos(lat * Math.PI / 180);
    for (const [a, o, amp, r] of plumes) { const d2 = ((lat - a) ** 2 + ((lon - o - 0.1 * k) * Math.cos(a * Math.PI / 180)) ** 2) / (r * r); v += amp * Math.exp(-d2) * (1 + 0.4 * Math.sin(k * Math.PI / 12 + o)); }
    v *= 1 + 0.15 * Math.sin(i * 0.7) * Math.cos(j * 0.9); f[j * GRID.nx + i] = Math.max(0, v); }
  fields.push(f); }
console.log(await writeRun(DATA, 'demo0000', times, fields));
