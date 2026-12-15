// The place list of the search box (owner, 15 Dec 2026: "ขยายรายการค้นหาเลย"), built once by hand; the page fetches it only
// when the search box is first typed into (rule 4), and no geocoding service is ever called.
// Inputs:
//   1. GeoNames cities15000 (every populated place of at least 15 000 people, and capitals; geonames.org, CC BY 4.0), as the JSON
//      that the Python package geonamescache ships (geonamescache/data/cities15000.json: name, latitude, longitude,
//      countrycode, population, alternatenames). The Thai name is the shortest alternate name in Thai script, where there is one.
//   2. The Thai districts (amphoe and khet) with their Thai and English names and provinces: data/static/th-adm2.json of
//      hotspot-smoke-watch (Royal Thai Survey Department 2022 via OCHA HDX COD-AB Thailand, CC BY-IGO), at the centre of the
//      district's area. Each province is also listed by itself, at its Mueang district (Bangkok at Phra Nakhon), with its own
//      name as its province (the page shows it as a province).
// Output geo/places.tsv, one place a line, biggest first (the GeoNames places by population, then the provinces and districts):
//   name <TAB> Thai name or "" <TAB> country code <TAB> lat <TAB> lon <TAB> province (English) <TAB> province (Thai)
// Run: node scripts/places.mjs <cities15000.json> <th-adm2.json>
import fs from 'node:fs/promises';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const clean = s => String(s || '').replace(/[\t\n\r]/g, ' ').trim();
const thai = s => /^[฀-๿ .()-]+$/.test(s) && /[฀-๿]/.test(s);
/** area centre of a GeoJSON Polygon / MultiPolygon (the largest part), [lat, lon] */
export function centre(g) {
  const polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
  let best = null;
  for (const p of polys) {
    const r = p[0]; let A = 0, x = 0, y = 0;
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) { const f = r[j][0] * r[i][1] - r[i][0] * r[j][1]; A += f; x += (r[j][0] + r[i][0]) * f; y += (r[j][1] + r[i][1]) * f; }
    if (A && (!best || Math.abs(A) > Math.abs(best.A))) best = { A, lat: y / (3 * A), lon: x / (3 * A) };
  }
  return best ? [best.lat, best.lon] : null;
}
export function lines(cities, adm2) {
  const r2 = x => +x.toFixed(2), out = [];
  for (const c of Object.values(cities).sort((a, b) => b.population - a.population)) {
    const th = (c.alternatenames || []).filter(thai).sort((a, b) => a.length - b.length)[0] || '';
    out.push([clean(c.name), th, c.countrycode, r2(c.latitude), r2(c.longitude), '', ''].join('\t'));
  }
  const prov = new Map(), dist = [];
  for (const f of adm2.features) {
    const p = f.properties, at = centre(f.geometry); if (!at) continue;
    dist.push([clean(p.en), clean(p.th), 'TH', r2(at[0]), r2(at[1]), clean(p.pen), clean(p.pth)].join('\t'));
    if (/^(Mueang|Phra Nakhon$)/.test(p.en) && !prov.has(p.pen)) prov.set(p.pen, [clean(p.pen), clean(p.pth), 'TH', r2(at[0]), r2(at[1]), clean(p.pen), clean(p.pth)].join('\t'));
  }
  return [...out, ...prov.values(), ...dist];
}
async function main() {
  const [a, b] = process.argv.slice(2); if (!a || !b) { console.log('usage: node scripts/places.mjs <cities15000.json> <th-adm2.json>'); process.exit(1); }
  const L = lines(JSON.parse(await fs.readFile(a, 'utf8')), JSON.parse(await fs.readFile(b, 'utf8')));
  await fs.writeFile(path.join(ROOT, 'geo', 'places.tsv'), L.join('\n') + '\n');
  console.log(`places: ${L.length} lines`);
}
if (import.meta.url === `file://${process.argv[1]}`) main();
