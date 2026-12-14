import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMetar, bilin, timeWeights, tDec } from './wxobs.mjs';

test('wxobs: METAR cache CSV is read by its header, knots to m/s, variable wind has no direction', () => {
  const csv = ['No errors', 'No warnings', '5 ms', 'data source=metars', '2 results',
    'raw_text,station_id,observation_time,latitude,longitude,temp_c,dewpoint_c,wind_dir_degrees,wind_speed_kt,precip_in,elevation_m',
    'VTBS 141300Z 05008KT 9999 FEW020 29/21 Q1012,VTBS,2026-12-14T13:00:00Z,13.69,100.75,29,21,50,8,,2',
    'KJFK 141251Z VRB03KT 10SM CLR 02/M05 A3010 RMK P0001,KJFK,2026-12-14T12:51:00Z,40.64,-73.78,2.2,-5,VRB,3,0.01,4',
    'XXXX bad,XXXX,,,,,,,,,'].join('\n');
  const r = parseMetar(csv);
  assert.equal(r.length, 2);
  assert.equal(r[0].id, 'VTBS'); assert.equal(r[0].T, 29); assert.ok(Math.abs(r[0].ws - 8 * 0.514444) < 1e-9); assert.equal(r[0].wd, 50); assert.equal(r[0].p1, null);
  assert.equal(r[1].wd, null); assert.ok(Math.abs(r[1].p1 - 0.254) < 1e-9); assert.equal(r[1].t, Date.UTC(2026, 11, 14, 12, 51));
});

test('wxobs: bilinear on the 0.25° grid wraps at the date line; time weights for instant fields and rain intervals', () => {
  const G = { lat0: -90, dlat: 0.25, ny: 721, lon0: -180, dlon: 0.25, nx: 1440 }, c = new Uint8Array(G.ny * G.nx).fill(150);   // 15 °C
  const j = (10 + 90) / 0.25; c[j * G.nx + 1439] = 170; c[j * G.nx + 0] = 130;   // 25 °C at 179.75°E, 5 °C at 180°W
  assert.equal(bilin(c, G, 10, 179.875, tDec), 15);
  assert.equal(bilin(c, G, 10, 0, tDec), 15);
  const t = [0, 3, 6].map(h => h * 3600e3);
  assert.deepEqual(timeWeights(t, 1.5 * 3600e3), { inst: [[0, 0.5], [1, 0.5]], rain: 1 });
  assert.deepEqual(timeWeights(t, 6 * 3600e3), { inst: [[2, 1]], rain: 2 });
  assert.deepEqual(timeWeights(t, 7 * 3600e3), { inst: null, rain: null });
  assert.equal(timeWeights(t, 0).rain, null);
});
