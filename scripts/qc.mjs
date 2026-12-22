// Automatic station check (owner, 19 Dec 2026: instead of a hand list), from the pair logs (pairs.mjs) that score.mjs reads.
// Only the stations themselves are compared, never the model, so leaving the suspects out of the scores cannot favour the model.
//
// A station-day is "suspect" when, in the 7 UTC days ending that day:
//   'h' / 'l'  on at least 3 days its daily median (at least 6 reports) differs from the median of the daily medians of its
//              neighbours (other stations 0.2-50 km away, at least 3 that day) by more than a factor 3 (values below 1 µg/m³
//              taken as 1) and by more than 15 µg/m³; 'h' when the newest such day it read higher, 'l' lower;
//   'j'        (that day only; owner, 21 Dec 2026) its daily median (at least 6 reports) is more than 10 times and more than 50 µg/m³
//              above both the neighbours' median of that day and its own median of the other days within 6 days before and after
//              (at least 3 such days): a one-day jump, as OpenAQ 4019582 (Cambridge, UK: 0 all week, 140-535 µg/m³ for 17 h of
//              20 Dec 2026 while its 8 neighbours read 6, then 0 again), which the 3-day rule cannot catch;
//   'z'        on at least one day it read 1 µg/m³ or less in every report (at least 12) while that neighbours' median was above 30;
//   'p'        (every day) its position is impossible: (0, 0), or south of 60° S while the swapped (lon, lat) lies within 50 km of a
//              place of geo/places.tsv (lat and lon exchanged by the provider, as OpenAQ 3349927, Valdosta, Georgia).
// Neighbours closer than 0.2 km are the same site reported twice, not an independent check. Real high pollution passes when
// the neighbours agree (tested on Bishkek, Karaganda, Khujand, Strumica, Sofia, Bucharest, 14-19 Dec 2026); stations without 3
// neighbours (most of China in OpenAQ) cannot be checked by rules h, l and z.
// The jump rule is one-sided and needs both references, from its test on the logs of 14-21 Dec 2026 (64,247 station-days with 3
// neighbours; README "Station check"): it adds 6 station-days of 6 stations (Cambridge UK, Canoga Park, Englewood, Salem and Easton
// US, Papendrecht NL), each alone among 8-284 neighbours, none in a pollution episode. Against the neighbours alone it would
// also take a basin station whose 3 neighbours lie 32-41 km away (Teplice, CZ: 33-52 µg/m³ every day) and the first days of
// stations the 3-day rule takes anyway; at a factor 5 and 30 µg/m³ a Yerevan station in an episode a neighbour shared; at a
// factor 3 and 15 µg/m³ 48 days, mostly real local smoke; and a low-side jump takes Almaty's foothill stations on days when
// their nearest neighbours read low too (clean air above the inversion). A fault shorter than half the reports of a UTC day
// does not move the daily median and is not caught by these rules, only by the hour rule below, at stations already found faulty.
//
// Spike hours (owner, 22 Dec 2026; spikeHours): at a station with a suspect day (h, l, j or z) at most 7 days before or after, an hour of
// its other days is left out too when it reads more than 10 times and more than 100 µg/m³ above both the median of its neighbours at that
// hour (at least 3 reporting) and its own median of the other hours within 72 h (at least 24). Test on the logs of 14-22 Dec 2026
// (1.19 million station-hours with 3 neighbours): 32 hours of 5 stations, among them the 8 h of 21 Dec at Cambridge (4019582); RMSE of
// Europe, day 1, 26.01 -> 25.84 µg/m³, world 31.90 -> 31.85, no hour the model had caught is lost. At every station the same limits
// take 139 hours of 63 stations, many rising and falling over hours as smoke from a fire nearby does: so only where a fault is known.
// The page is not changed by it: a station is marked by day, as before.
// Test on the logs of 14-19 Dec 2026: README "Station check". Used by score.mjs (the scores leave suspect station-days out)
// and stations.mjs (the page marks the station; it is still shown); the fits and shadow tests leave them out too (owner, 20 Dec 2026:
// dropSuspects in fit_downscale.mjs, experts.mjs, fit_experts.mjs, kalman_replay.mjs; held_shadow.mjs skips the marked stations).
import { readFile } from 'node:fs/promises';

export const QC = { days: 7, km: 50, sameKm: 0.2, minNb: 3, minDayN: 6, factor: 3, absDiff: 15, minBad: 3, lowV: 1, lowNb: 30, lowDayN: 12,
  jFactor: 10, jAbs: 50, jDays: 6, jMinOwn: 3, sFactor: 10, sAbs: 100, sNear: 7, sOwnH: 72, sMinOwn: 24 };

const median = a => { const s = Float64Array.from(a).sort(), n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : null; };
export const kmBetween = (a1, o1, a2, o2) => { const r = Math.PI / 180, s = Math.sin((a2 - a1) * r / 2) ** 2 + Math.cos(a1 * r) * Math.cos(a2 * r) * Math.sin((o2 - o1) * r / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(s))); };
const dayOf = (s, k) => new Date(Date.parse(s + 'T00:00Z') + k * 864e5).toISOString().slice(0, 10);

/** pair-log texts -> { pos: Map loc -> [lat, lon] (newest), days: Map loc -> Map day -> { med, n, max } }; each loc + t once */
export function dailyOf(texts) {
  const seen = new Set(), pos = new Map(), vals = new Map();
  for (const txt of texts) for (const line of txt.split('\n').slice(1)) {
    if (!line) continue; const c = line.split(','), key = c[1] + '|' + c[0]; if (seen.has(key)) continue; seen.add(key);
    const o = +c[4]; if (!Number.isFinite(o)) continue;
    const p = pos.get(c[1]); if (!p || p[2] < c[0]) pos.set(c[1], [+c[2], +c[3], c[0]]);
    const dk = c[1] + '|' + c[0].slice(0, 10); let a = vals.get(dk); if (!a) vals.set(dk, a = []); a.push(o);
  }
  const days = new Map();
  for (const [dk, a] of vals) { const [loc, day] = dk.split('|'); if (!days.has(loc)) days.set(loc, new Map());
    days.get(loc).set(day, { med: median(a), n: a.length, max: Math.max(...a) }); }
  return { pos: new Map([...pos].map(([k, p]) => [k, [p[0], p[1]]])), days };
}

/** Map loc -> [lat, lon] -> Map loc -> [neighbour locs] (sameKm < distance <= km), through 1° buckets */
export function neighbours(pos, km = QC.km, sameKm = QC.sameKm) {
  const B = new Map(), key = (y, x) => y + '_' + x, out = new Map();
  for (const [loc, [a, o]] of pos) { const k = key(Math.floor(a), Math.floor(o)); if (!B.has(k)) B.set(k, []); B.get(k).push(loc); }
  for (const [loc, [a, o]] of pos) {
    const y0 = Math.floor(a), x0 = Math.floor(o), dx = Math.ceil(km / (111 * Math.max(0.05, Math.cos(Math.min(89, Math.abs(a) + 1) * Math.PI / 180)))), nb = [];
    for (let y = y0 - 1; y <= y0 + 1; y++) for (let x = x0 - dx; x <= x0 + dx; x++) for (const j of B.get(key(y, ((x + 180) % 360 + 360) % 360 - 180)) || []) {
      if (j === loc) continue; const p = pos.get(j), d = kmBetween(a, o, p[0], p[1]); if (d > sameKm && d <= km) nb.push(j); }
    out.set(loc, nb);
  }
  return out;
}

/** position rule: (0, 0), or south of 60° S with the swapped position within 50 km of a place ([[lat, lon], ...]) */
export function badPosition(lat, lon, places) {
  if (Math.abs(lat) < 0.01 && Math.abs(lon) < 0.01) return true;
  if (lat >= -60 || Math.abs(lon) > 90) return false;
  return places.some(([pa, po]) => Math.abs(pa - lon) < 0.5 && kmBetween(lon, lat, pa, po) <= 50);
}

const farAbove = (v, ref, f, a) => v / Math.max(ref, 1) > f && v - ref > a;

/** pair-log texts (+ places for the position rule) -> Map loc -> Map day -> code ('h', 'l', 'j', 'z', 'p'): the suspect station-days */
export function suspects(texts, places = [], cfg = QC) {
  const { pos, days } = dailyOf(texts), NB = neighbours(pos, cfg.km, cfg.sameKm), bad = new Map(), jump = new Map(), out = new Map();
  const allDays = [...new Set([...days.values()].flatMap(m => [...m.keys()]))].sort();
  for (const [loc, dm] of days) {
    const b = new Map();
    for (const [day, x] of dm) {
      const nv = []; for (const j of NB.get(loc)) { const y = days.get(j)?.get(day); if (y && y.n >= cfg.minDayN) nv.push(y.med); }
      if (nv.length < cfg.minNb) continue; const m = median(nv);
      if (x.n >= cfg.minDayN && Math.max(x.med, m) / Math.max(Math.min(x.med, m), 1) > cfg.factor && Math.abs(x.med - m) > cfg.absDiff) b.set(day, x.med > m ? 'h' : 'l');
      if (x.n >= cfg.lowDayN && x.max <= cfg.lowV && m > cfg.lowNb) b.set(day, 'z');
      if (x.n >= cfg.minDayN && farAbove(x.med, m, cfg.jFactor, cfg.jAbs)) {   // a one-day jump: also far above its own other days
        const own = []; for (let k = -cfg.jDays; k <= cfg.jDays; k++) { const y = k && dm.get(dayOf(day, k)); if (y && y.n >= cfg.minDayN) own.push(y.med); }
        if (own.length >= cfg.jMinOwn && farAbove(x.med, median(own), cfg.jFactor, cfg.jAbs)) { if (!jump.has(loc)) jump.set(loc, new Set()); jump.get(loc).add(day); }
      }
    }
    if (b.size) bad.set(loc, b);
  }
  for (const loc of days.keys()) {
    const p = pos.get(loc), isP = badPosition(p[0], p[1], places), b = bad.get(loc), J = jump.get(loc), s = new Map();
    for (const day of allDays) {
      if (isP) { s.set(day, 'p'); continue; } if (!b) continue;   // a jump day is in b too (as 'h')
      let n = 0, last = null, z = false;
      for (let k = cfg.days - 1; k >= 0; k--) { const c = b.get(dayOf(day, -k)); if (!c) continue; if (c === 'z') z = true; else { n++; last = c; } }
      if (z) s.set(day, 'z'); else if (n >= cfg.minBad) s.set(day, last); else if (J?.has(day)) s.set(day, 'j');
    }
    if (s.size) out.set(loc, s);
  }
  return out;
}

/** geo/places.tsv text -> [[lat, lon], ...] */
export const placesOf = txt => txt.split('\n').filter(Boolean).map(l => { const c = l.split('\t'); return [+c[3], +c[4]]; }).filter(p => Number.isFinite(p[0]) && Number.isFinite(p[1]));

/** the places of geo/places.tsv for the position rule ([] when the file cannot be read) */
export const loadPlaces = async () => placesOf(await readFile(new URL('../geo/places.tsv', import.meta.url), 'utf8').catch(() => ''));

/** pair-log texts, the suspects() of them -> Set "loc|t" (t as in the logs): the spike hours of stations already found faulty (see above) */
export function spikeHours(texts, sus, cfg = QC) {
  const faulty = new Map([...sus].map(([loc, m]) => [loc, [...m].filter(([, c]) => c !== 'p').map(([d]) => Date.parse(d + 'T00:00Z') / 864e5)]).filter(([, d]) => d.length)), out = new Set();
  if (!faulty.size) return out;
  // positions of all stations, then the values of the faulty ones and their neighbours only
  const pos = new Map(), at = new Map(), cut = l => { const a = l.indexOf(','), b = l.indexOf(',', a + 1); return [l.slice(0, a), l.slice(a + 1, b), b]; };
  for (const txt of texts) for (const l of txt.split('\n').slice(1)) { if (!l) continue; const [t, loc, b] = cut(l);
    if (!at.has(loc) || at.get(loc) < t) { const c = l.slice(b + 1, b + 40).split(','); at.set(loc, t); pos.set(loc, [+c[0], +c[1]]); } }
  const NB = neighbours(pos, cfg.km, cfg.sameKm), V = new Map();
  for (const loc of faulty.keys()) for (const j of [loc, ...(NB.get(loc) || [])]) V.set(j, new Map());
  for (const txt of texts) for (const l of txt.split('\n').slice(1)) { if (!l) continue; const [t, loc] = cut(l), m = V.get(loc); if (!m) continue;
    const v = l.split(',')[4], h = Date.parse(t) / 36e5; if (v !== '' && Number.isFinite(+v) && !m.has(h)) m.set(h, [+v, t]); }
  for (const [loc, bad] of faulty) { const m = V.get(loc);
    for (const [h, [o, t]] of m) {
      const day = Math.floor(h / 24); if (o <= cfg.sAbs || sus.get(loc).has(t.slice(0, 10)) || !bad.some(d => Math.abs(d - day) <= cfg.sNear)) continue;
      const nv = NB.get(loc).map(j => V.get(j).get(h)?.[0]).filter(v => v != null); if (nv.length < cfg.minNb || !farAbove(o, median(nv), cfg.sFactor, cfg.sAbs)) continue;
      const own = []; for (let k = -cfg.sOwnH; k <= cfg.sOwnH; k++) { const y = k && m.get(h + k); if (y) own.push(y[0]); }
      if (own.length >= cfg.sMinOwn && farAbove(o, median(own), cfg.sFactor, cfg.sAbs)) out.add(loc + '|' + t);
    } }
  return out;
}

/** fits and shadow tests leave the suspect station-days (owner, 20 Dec 2026) and the spike hours out too, as score.mjs does:
 *  pair-log texts -> { texts without those rows, dropped: rows left out, stationDays, hours: spike hours } */
export function dropSuspects(texts, places = [], sus = suspects(texts, places), hrs = spikeHours(texts, sus)) {
  let dropped = 0;
  const out = texts.map(txt => { const L = txt.split('\n'), keep = [L[0]];
    for (let k = 1; k < L.length; k++) { const l = L[k]; if (!l) continue; const a = l.indexOf(','), b = l.indexOf(',', a + 1), loc = l.slice(a + 1, b);
      if (sus.get(loc)?.has(l.slice(0, 10)) || (hrs.size && hrs.has(loc + '|' + l.slice(0, a)))) dropped++; else keep.push(l); }
    return keep.join('\n') + '\n'; });
  return { texts: out, dropped, stationDays: [...sus.values()].reduce((a, m) => a + m.size, 0), hours: hrs.size };
}
