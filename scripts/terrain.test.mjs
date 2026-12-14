import test from 'node:test';
import assert from 'node:assert/strict';
import { terrainFields, terrainCodes, DZ_STEP } from './terrain.mjs';

test('terrain: a peak has positive curvature and slopes facing away from it', () => {
  const ny = 7, nx = 7, z = new Float32Array(ny * nx);
  for (let J = 0; J < ny; J++) for (let I = 0; I < nx; I++) z[J * nx + I] = 1000 - 200 * Math.hypot(J - 3, I - 3);
  const F = terrainFields(z, ny, nx), c = 3 * nx + 3;
  assert.ok(F.curv[c] > 0, 'peak curvature > 0');
  assert.ok(F.gx[3 * nx + 1] > 0 && F.gx[3 * nx + 5] < 0, 'east slope west of the peak, west slope east of it');
  assert.ok(F.gy[1 * nx + 3] > 0 && F.gy[5 * nx + 3] < 0, 'north slope south of the peak');
});

test('terrain: codes are bounded and sea cells stay zero', () => {
  const n = 100, z = new Float32Array(n), F = { dz: new Float32Array(n), gx: new Float32Array(n), gy: new Float32Array(n), curv: new Float32Array(n) };
  for (let q = 0; q < n; q++) { z[q] = q < 50 ? 0 : 100 * q; F.dz[q] = 10000 - 200 * q; F.gx[q] = q / 100; F.gy[q] = -q / 100; F.curv[q] = q % 7 - 3; }
  const { C } = terrainCodes(F, z);
  for (const a of C) for (let q = 0; q < n; q++) { assert.ok(a[q] >= -127 && a[q] <= 127); if (q < 50) assert.equal(a[q], 0); }
  assert.equal(C[0][60], Math.round((10000 - 12000) / DZ_STEP));
});
