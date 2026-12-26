// Official tropical-cyclone forecast tracks (owner, 15 Dec 2026: "ใช้เส้นทางพยากรณ์ทางการ", official tracks rather than a
// tracker of our own on the ECMWF pressure). Shown as issued, never changed or made by us (CLAUDE.md rule 6).
//
// Sources (both US government works, public domain; no key):
//  - JTWC (Joint Typhoon Warning Center): the warnings of the western North Pacific, the North Indian Ocean and the southern
//    hemisphere (and of the central and eastern Pacific). The RSS feed lists the storms with a warning; each warning's ".tcw"
//    (JMV 3.0) file holds the forecast positions (to 120 h), the 1-min sustained wind, the 34-kt wind radii and the past track.
//  - NHC (National Hurricane Center, with the Central Pacific Hurricane Center): the Atlantic and the eastern and central
//    Pacific. CurrentStorms.json lists the storms; each forecast/advisory (TCM) text holds the forecast positions. The TCM has
//    no past track, so the positions of the advisories are kept in <DATA>/state/storm-track.json (14 days).
//    Where both have a storm (eastern and central Pacific) the NHC advisory is used: NHC is the WMO centre there.
//
// Writes the "storms" part of <DATA>/latest.json: { built, src: { jtwc, nhc } (true = read this hour), list: [{ id, name, agency,
// basin, adv, issued (ms), past: [[t, lat, lon, kt]], fc: [[t (ms), lat, lon, kt, r34 (largest radius of 34-kt winds, nm, or
// null), note]] }] }. The first fc point is the position at the time of the warning. A source that fails keeps its storms of
// the last good hour while their warning is under 24 h old, and so does a storm whose own file could not be fetched while
// the list of its source was read. Never fails the run (continue-on-error in the workflow).
import fs from 'node:fs/promises';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..'), DATA = process.env.GB_DATA || path.join(ROOT, 'data');
const JTWC_RSS = 'https://www.metoc.navy.mil/jtwc/rss/jtwc.rss', NHC_LIST = 'https://www.nhc.noaa.gov/CurrentStorms.json';
const H = 3600e3, STALE = 24 * H, KEEP_TRACK = 14 * 24 * H;
const warn = m => { console.log('storms: ' + m); if (process.env.GITHUB_ACTIONS) console.log(`::warning title=Storms::${m}`); };

async function get(u) {
  for (let k = 0; ; k++) {
    try { const r = await fetch(u, { signal: AbortSignal.timeout(30e3), headers: { 'user-agent': 'sea-haf-gb (storm tracks)' } }); if (!r.ok) throw new Error('HTTP ' + r.status); return await r.text(); }
    catch (e) { if (k >= 2) throw new Error(`${u}: ${e.message}`); await new Promise(r => setTimeout(r, 5e3 * (k + 1))); }
  }
}
const r1 = x => Math.round(x * 10) / 10;
const lat10 = (v, h) => (h === 'S' ? -1 : 1) * (+v / 10), lon10 = (v, h) => (h === 'W' ? -1 : 1) * (+v / 10);
// JTWC basin from the letter of the number (07P, 05S, 26W, 01B, 02A, 07E, 01C)
const BASIN = { W: 'WP', A: 'IO', B: 'IO', S: 'SH', P: 'SH', E: 'EP', C: 'CP', L: 'AL', Q: 'AL' };

/** a JTWC .tcw (JMV 3.0) file -> storm, or null */
// a Tropical Cyclone Formation Alert (an invest area that may become a storm): the same folder and file type as a warning, but
// no forecast track, so there is nothing to draw; it is a normal state, not a file that failed
export const isTcfa = text => /^ALERT\s/.test(text) && /TROPICAL CYCLONE FORMATION ALERT/.test(text);
export function parseTcw(text) {
  const L = text.split(/\r?\n/);
  const hd = L.findIndex(l => /^\d{10}\s+\d{2}[A-Z]\s/.test(l)); if (hd < 0) return null;
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})\s+(\d{2}[A-Z])\s+(\S+)\s+(\d+)/.exec(L[hd]); if (!m) return null;
  const t0 = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4]), id = m[5], name = m[6] === 'INVEST' || m[6] === 'NONAME' ? null : m[6];
  // issue time: the WMO header "WTPN31 PGTW 150300" (day, hour, minute) near t0
  let issued = t0; const w = /^\w{6}\s+\w{4}\s+(\d{2})(\d{2})(\d{2})/.exec(L[0] || '');
  if (w) { const d = new Date(t0); let t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), +w[1], +w[2], +w[3]); if (t - t0 > 15 * 24 * H) t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, +w[1], +w[2], +w[3]); else if (t0 - t > 15 * 24 * H) t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, +w[1], +w[2], +w[3]); issued = t; }
  const notes = {};
  for (const l of L) { const a = /^\s+(\d{3})HR\s+(.+?)\s*$/.exec(l); if (a) notes[+a[1]] = a[2]; }
  const fc = [];
  for (const l of L) {
    const f = /^T(\d{3})\s+(\d{2,3})([NS])\s+(\d{3,4})([EW])\s+(\d{3})(.*)$/.exec(l); if (!f) continue;
    const r = /R034((?:\s+\d{3}\s+\w\w\s+QD){4})/.exec(f[7]), r34 = r ? Math.max(...[...r[1].matchAll(/(\d{3})\s+\w\w\s+QD/g)].map(q => +q[1])) : null;
    fc.push([t0 + +f[1] * H, r1(lat10(f[2], f[3])), r1(lon10(f[4], f[5])), +f[6], r34 || null, notes[+f[1]] || '']);
  }
  if (!fc.length) return null;
  const seen = new Map();
  for (const l of L) {
    const p = /^(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})\s*(\d{1,3})([NS])\s*(\d{1,4})([EW])\s+(\d{1,3})\s*$/.exec(l); if (!p) continue;
    const t = Date.UTC(2000 + +p[2], +p[3] - 1, +p[4], +p[5]); if (t > t0) continue;
    seen.set(t, [t, r1(lat10(p[6], p[7])), r1(lon10(p[8], p[9])), +p[10]]);
  }
  const past = [...seen.values()].sort((a, b) => a[0] - b[0]);
  return { id: 'JTWC-' + id + '-' + new Date(t0).getUTCFullYear(), num: id, name, agency: 'JTWC', basin: BASIN[id[2]] || '', adv: +m[7], issued, past, fc };
}

const MON = { JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5, JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11 };
const ll = (a, h) => (h === 'S' || h === 'W' ? -1 : 1) * +a;
/** an NHC forecast/advisory (TCM) text -> storm, or null */
export function parseTcm(text) {
  const t = text.replace(/\r/g, '');
  const hd = /^\s*(.+?)\s+FORECAST\/ADVISORY NUMBER\s+(\d+)/m.exec(t), sid = /\b(AL|EP|CP)(\d{2})(\d{4})\b/.exec(t);
  const ti = /^(\d{2})(\d{2}) UTC \w{3} (\w{3}) (\d{2}) (\d{4})/m.exec(t); if (!hd || !sid || !ti) return null;
  const issued = Date.UTC(+ti[5], MON[ti[3]], +ti[4], +ti[1], +ti[2]);
  // DD/HHMMZ near the advisory time (the month may roll over)
  const at = (d, hm) => { const b = new Date(issued); let x = Date.UTC(b.getUTCFullYear(), b.getUTCMonth(), +d, +hm.slice(0, 2), +hm.slice(2)); if (issued - x > 15 * 24 * H) x = Date.UTC(b.getUTCFullYear(), b.getUTCMonth() + 1, +d, +hm.slice(0, 2), +hm.slice(2)); else if (x - issued > 15 * 24 * H) x = Date.UTC(b.getUTCFullYear(), b.getUTCMonth() - 1, +d, +hm.slice(0, 2), +hm.slice(2)); return x; };
  const words = hd[1].trim().split(/\s+/), name = words.length > 1 ? words[words.length - 1] : null;   // the last word ("TROPICAL STORM ALBERTO")
  const r34 = s => { const q = /^34 KT\.+\s*(\d+)NE\s+(\d+)SE\s+(\d+)SW\s+(\d+)NW/m.exec(s); return q ? Math.max(+q[1], +q[2], +q[3], +q[4]) || null : null; };
  const fc = [], past = [];
  const c = /CENTER LOCATED NEAR\s+([\d.]+)([NS])\s+([\d.]+)([EW]) AT (\d{2})\/(\d{4})Z/.exec(t);
  if (c) { const ms = /MAX SUSTAINED WINDS\s+(\d+) KT/.exec(t), blk = t.slice(c.index, t.indexOf('REPEAT') > 0 ? t.indexOf('REPEAT') : undefined);
    fc.push([at(c[5], c[6]), r1(ll(c[1], c[2])), r1(ll(c[3], c[4])), ms ? +ms[1] : null, r34(blk), '']); }
  const was = /AT (\d{2})\/(\d{4})Z CENTER WAS LOCATED NEAR\s+([\d.]+)([NS])\s+([\d.]+)([EW])/.exec(t);
  if (was) past.push([at(was[1], was[2]), r1(ll(was[3], was[4])), r1(ll(was[5], was[6])), null]);
  const re = /(?:FORECAST|OUTLOOK) VALID (\d{2})\/(\d{4})Z\s+([\d.]+)([NS])\s+([\d.]+)([EW])([^\n]*)\n([\s\S]*?)(?=\n\s*\n)/g;
  for (let f; (f = re.exec(t));) {
    const mw = /MAX WIND\s+(\d+) KT/.exec(f[8]), tag = (f[7].match(/\.\.\.(.+)$/) || [])[1] || '';
    fc.push([at(f[1], f[2]), r1(ll(f[3], f[4])), r1(ll(f[5], f[6])), mw ? +mw[1] : null, r34(f[8]), tag.trim()]);
  }
  if (!fc.length) return null;
  return { id: 'NHC-' + sid[1] + sid[2] + sid[3], num: sid[1] + sid[2], name, agency: 'NHC', basin: sid[1], adv: +hd[2], issued, past, fc };
}
/** the text of an NHC product page (<pre>…</pre>, HTML entities decoded) */
export function preText(html) {
  const m = /<pre[^>]*>([\s\S]*?)<\/pre>/i.exec(html), s = m ? m[1] : html;
  return s.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
}
/** the storms of the last good hour that belong to one file or advisory that could not be fetched this hour (its source's list
 *  was read, so the storm still has a warning): ref is a JTWC .tcw link (wp2626.tcw: basin, number, season) or an NHC storm id (al142024) */
const TCW_BASIN = { wp: 'W', io: 'AB', sh: 'SP', ep: 'E', cp: 'C', al: 'LQ' };
export function keptFor(old, ref) {
  const f = /([a-z]{2})(\d{2})\d{2}\.tcw$/.exec(ref);
  if (f) return old.filter(s => s.agency === 'JTWC' && s.num && s.num.slice(0, 2) === f[2] && (TCW_BASIN[f[1]] || '').includes(s.num[2]));
  return old.filter(s => s.agency === 'NHC' && s.id === 'NHC-' + String(ref).toUpperCase());
}
/** the .tcw links of the JTWC RSS feed */
export const tcwLinks = rss => [...new Set([...rss.matchAll(/https:\/\/www\.metoc\.navy\.mil\/jtwc\/products\/[a-z]{2}\d{4}\.tcw/g)].map(m => m[0]))];

async function readJson(f, d) { try { return JSON.parse(await fs.readFile(f, 'utf8')); } catch (e) { return d; } }

async function main() {
  const now = Date.now(), lp = path.join(DATA, 'latest.json'), tp = path.join(DATA, 'state', 'storm-track.json');
  const old = ((await readJson(lp, {})).storms || {}).list || [], track = await readJson(tp, {});
  const src = { jtwc: false, nhc: false }, got = [];
  try {
    const links = tcwLinks(await get(JTWC_RSS));
    for (const u of links) { try { const t = await get(u), s = parseTcw(t); if (s) got.push(s); else if (isTcfa(t)) console.log('storms: JTWC formation alert, no forecast track (not shown): ' + u); else warn('JTWC file not read: ' + u); } catch (e) { warn(e.message); got.push(...keptFor(old, u)); } }
    src.jtwc = true;
  } catch (e) { warn('JTWC: ' + e.message); }
  try {
    const list = JSON.parse(await get(NHC_LIST)).activeStorms || [];
    for (const s of list) {
      const u = (s.forecastAdvisory && s.forecastAdvisory.url) || (s.binNumber ? `https://www.nhc.noaa.gov/text/MIATCM${s.binNumber}.shtml` : null); if (!u) continue;
      try { const p = parseTcm(preText(await get(u))); if (p) { if (!p.name && s.name) p.name = s.name; got.push(p); } else warn('NHC advisory not read: ' + u); } catch (e) { warn(e.message); got.push(...keptFor(old, s.id || '')); }
    }
    src.nhc = true;
  } catch (e) { warn('NHC: ' + e.message); }
  // a source that failed keeps its storms of the last good hour
  for (const s of old) if (!src[s.agency.toLowerCase()]) got.push(s);
  // NHC first where both have the storm (eastern / central Pacific): drop JTWC's E and C numbers while NHC was read
  let list = got.filter(s => now - s.issued < STALE && !(s.agency === 'JTWC' && src.nhc && (s.basin === 'EP' || s.basin === 'CP')));
  // NHC: the past track from the positions of its advisories (kept 14 days)
  for (const s of list) if (s.agency === 'NHC') {
    const k = s.id, tr = (track[k] = track[k] || { seen: 0, pts: {} }); tr.seen = now;
    for (const p of [...s.past, s.fc[0]]) if (p && !(tr.pts[p[0]] && tr.pts[p[0]][2] != null && p[3] == null)) tr.pts[p[0]] = [p[1], p[2], p[3]];
    s.past = Object.entries(tr.pts).map(([t, q]) => [+t, ...q]).filter(p => p[0] < s.fc[0][0]).sort((a, b) => a[0] - b[0]);
  }
  for (const k of Object.keys(track)) if (now - track[k].seen > KEEP_TRACK) delete track[k];
  list = list.map(({ num, ...s }) => ({ ...s, num })).sort((a, b) => b.fc[0][3] - a.fc[0][3]);
  await fs.mkdir(path.dirname(tp), { recursive: true }); await fs.writeFile(tp, JSON.stringify(track));
  // latest.json is read again just before writing: other steps write it too
  const L = await readJson(lp, {}); L.storms = { built: now, src, list }; await fs.writeFile(lp, JSON.stringify(L));
  console.log(`storms: ${list.length} active (${list.map(s => `${s.agency} ${s.num} ${s.name || ''} ${s.fc[0][3]} kt`).join('; ') || 'none'}); JTWC ${src.jtwc ? 'read' : 'failed'}, NHC ${src.nhc ? 'read' : 'failed'}`);
}
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) main().catch(e => { warn(e.message); process.exitCode = 0; });
