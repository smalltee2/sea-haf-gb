import test from 'node:test';
import assert from 'node:assert/strict';
import { centre, lines } from './places.mjs';

test('area centre of a square, and the larger part of a MultiPolygon', () => {
  const sq = (x, y, d) => [[[x, y], [x + d, y], [x + d, y + d], [x, y + d], [x, y]]];
  assert.deepEqual(centre({ type: 'Polygon', coordinates: sq(100, 10, 2) }).map(v => +v.toFixed(6)), [11, 101]);
  assert.deepEqual(centre({ type: 'MultiPolygon', coordinates: [sq(0, 0, 1), sq(100, 10, 2)] }).map(v => +v.toFixed(6)), [11, 101]);
});

test('places: biggest first, Thai name, provinces and districts', () => {
  const cities = { a: { name: 'Small', latitude: 1, longitude: 2, countrycode: 'XX', population: 20000, alternatenames: [] },
    b: { name: 'Paris', latitude: 48.853, longitude: 2.349, countrycode: 'FR', population: 2e6, alternatenames: ['Parigi', 'ปารีส', 'กรุงปารีส'] } };
  const sq = [[[99, 18], [100, 18], [100, 19], [99, 19], [99, 18]]];
  const adm2 = { features: [{ properties: { en: 'Mueang Lampang', th: 'เมืองลำปาง', pen: 'Lampang', pth: 'ลำปาง' }, geometry: { type: 'Polygon', coordinates: sq } },
    { properties: { en: 'Hang Chat', th: 'ห้างฉัตร', pen: 'Lampang', pth: 'ลำปาง' }, geometry: { type: 'Polygon', coordinates: sq } }] };
  const L = lines(cities, adm2).map(l => l.split('\t'));
  assert.deepEqual(L[0], ['Paris', 'ปารีส', 'FR', '48.85', '2.35', '', '']);
  assert.equal(L[1][0], 'Small');
  assert.deepEqual(L[2], ['Lampang', 'ลำปาง', 'TH', '18.5', '99.5', 'Lampang', 'ลำปาง']);   // the province, at its Mueang district
  assert.deepEqual(L.slice(3).map(l => l[0]), ['Mueang Lampang', 'Hang Chat']);
});
