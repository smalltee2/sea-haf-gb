import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTcw, parseTcm, preText, tcwLinks, isTcfa, keptFor } from './storms.mjs';

// trimmed from the JTWC warning of 05S (Bertrand), 15 Dec 2026 03Z
const TCW = `WTXS51 PGTW 150300
WARNING    ATCG MIL 05S SIO 261215013040
2026121500 05S BERTRAND   031  01 170 10 SATL 060
T000 189S 0676E 090 R064 045 NE QD 045 SE QD 045 SW QD 040 NW QD R050 060 NE QD 070 SE QD 060 SW QD 055 NW QD R034 090 NE QD 130 SE QD 120 SW QD 080 NW QD
T012 206S 0679E 075 R064 030 NE QD 030 SE QD 030 SW QD 030 NW QD R034 090 NE QD 130 SE QD 110 SW QD 070 NW QD
T036 222S 0692E 045 R034 050 NE QD 080 SE QD 070 SW QD 030 NW QD
T048 222S 0703E 035 R034 000 NE QD 070 SE QD 060 SW QD 000 NW QD
AMP
    036HR BECOMING EXTRATROPICAL
    048HR EXTRATROPICAL
SUBJ:  TROPICAL CYCLONE 05S (BERTRAND) WARNING NR 031
NEXT WARNINGS AT 151500Z AND 160300Z.//
0526112706  39S 985E  20
0526112712  41S 993E  20
0526121418 179S 674E  95
0526121418 179S 674E  95
0526121500 189S 676E  90
NNNN`;

test('JTWC .tcw: forecast, wind radii, notes and the past track', () => {
  const s = parseTcw(TCW);
  assert.equal(s.agency, 'JTWC'); assert.equal(s.num, '05S'); assert.equal(s.name, 'BERTRAND'); assert.equal(s.basin, 'SH'); assert.equal(s.adv, 31);
  assert.equal(s.issued, Date.UTC(2026, 11, 15, 3));
  assert.deepEqual(s.fc[0], [Date.UTC(2026, 11, 15, 0), -18.9, 67.6, 90, 130, '']);
  assert.deepEqual(s.fc[2], [Date.UTC(2026, 11, 16, 12), -22.2, 69.2, 45, 80, 'BECOMING EXTRATROPICAL']);
  assert.equal(s.fc[3][4], 70);
  assert.equal(s.past.length, 4);   // the repeated line once
  assert.deepEqual(s.past[0], [Date.UTC(2026, 10, 27, 6), -3.9, 98.5, 20]);
  assert.deepEqual(s.past[3], [Date.UTC(2026, 11, 15, 0), -18.9, 67.6, 90]);
});

test('JTWC: western hemisphere longitudes and the month of the issue time', () => {
  const s = parseTcw(TCW.replace('WTXS51 PGTW 150300', 'WTPN31 PGTW 312100').replace('2026121500 05S', '2027010100 05S').replace('0676E', '1776W'));
  assert.equal(s.fc[0][2], -177.6);
  assert.equal(s.issued, Date.UTC(2026, 11, 31, 21));
});

const TCM = `<html><pre>
ZCZC MIATCMAT4 ALL
HURRICANE MILTON FORECAST/ADVISORY NUMBER  15
NWS NATIONAL HURRICANE CENTER MIAMI FL       AL142024
2100 UTC TUE OCT 08 2024

HURRICANE CENTER LOCATED NEAR 22.7N  87.5W AT 08/2100Z
MAX SUSTAINED WINDS 145 KT WITH GUSTS TO 175 KT.
64 KT....... 25NE  25SE  25SW  25NW.
34 KT....... 70NE  80SE  80SW 120NW.
12 FT SEAS..120NE 120SE 300SW 300NW.

REPEAT...CENTER LOCATED NEAR 22.7N  87.5W AT 08/2100Z
AT 08/1800Z CENTER WAS LOCATED NEAR 22.5N  88.1W

FORECAST VALID 09/0600Z 23.8N  86.4W
MAX WIND 145 KT...GUSTS 175 KT.
34 KT...100NE 100SE  80SW 120NW.

FORECAST VALID 10/1800Z 28.1N  80.7W...INLAND
MAX WIND  75 KT...GUSTS  90 KT.
34 KT...240NE 150SE 120SW 180NW.

OUTLOOK VALID 13/1800Z 31.8N  60.0W...POST-TROP/EXTRATROP
MAX WIND  40 KT...GUSTS  50 KT.
34 KT...  0NE 120SE 120SW 120NW.

NEXT ADVISORY AT 09/0300Z
</pre></html>`;

test('NHC forecast/advisory: position, forecasts, outlook and the previous position', () => {
  const s = parseTcm(preText(TCM));
  assert.equal(s.agency, 'NHC'); assert.equal(s.num, 'AL14'); assert.equal(s.name, 'MILTON'); assert.equal(s.adv, 15);
  assert.equal(s.issued, Date.UTC(2024, 9, 8, 21));
  assert.deepEqual(s.fc[0], [Date.UTC(2024, 9, 8, 21), 22.7, -87.5, 145, 120, '']);
  assert.deepEqual(s.fc[2], [Date.UTC(2024, 9, 10, 18), 28.1, -80.7, 75, 240, 'INLAND']);
  assert.deepEqual(s.fc[3], [Date.UTC(2024, 9, 13, 18), 31.8, -60, 40, 120, 'POST-TROP/EXTRATROP']);
  assert.equal(s.fc.length, 4);
  assert.deepEqual(s.past, [[Date.UTC(2024, 9, 8, 18), 22.5, -88.1, null]]);
});

test('NHC: storm names of more than one word keep the last word; RSS links', () => {
  const s = parseTcm(preText(TCM.replace('HURRICANE MILTON', 'TROPICAL STORM ALBERTO')));
  assert.equal(s.name, 'ALBERTO');
  const rss = `<a href='https://www.metoc.navy.mil/jtwc/products/sh0527.tcw'>x</a><a href='https://www.metoc.navy.mil/jtwc/products/sh0527.tcw'>y</a>
    <a href='https://www.metoc.navy.mil/jtwc/products/wp2603.tcw'>z</a><a href='https://www.metoc.navy.mil/jtwc/products/sh0527web.txt'>w</a>`;
  assert.deepEqual(tcwLinks(rss), ['https://www.metoc.navy.mil/jtwc/products/sh0527.tcw', 'https://www.metoc.navy.mil/jtwc/products/wp2603.tcw']);
  assert.equal(parseTcw('nothing here'), null); assert.equal(parseTcm('nothing here'), null);
});

test('JTWC formation alert (no forecast track): not a storm, and known as an alert, not a broken file', () => {
  // the head of sh9427.tcw of 21 Dec 2026 (invest 94P)
  const A = 'ALERT      ATCF MIL 94P XXX 261221060000\n2026122106\n  -9.1 212.7\n -11.5 212.9\n120\n  -9.3 212.7\n211200\n2612211151\n1\nSUBJ/TROPICAL CYCLONE FORMATION ALERT//\nWTPS21 PGTW 210800\nRMKS/\n';
  assert.equal(parseTcw(A), null); assert.equal(isTcfa(A), true);
  assert.equal(isTcfa(TCW), false); assert.equal(isTcfa('nothing here'), false);
});

test('a storm whose own file could not be fetched keeps its last warning; a storm no longer listed does not', () => {
  const old = [{ id: 'JTWC-08P-2026', num: '08P', agency: 'JTWC' }, { id: 'JTWC-08W-2026', num: '08W', agency: 'JTWC' }, { id: 'JTWC-01B-2026', num: '01B', agency: 'JTWC' },
    { id: 'NHC-AL142024', num: 'AL14', agency: 'NHC' }, { id: 'NHC-EP142024', num: 'EP14', agency: 'NHC' }];
  assert.deepEqual(keptFor(old, 'https://www.metoc.navy.mil/jtwc/products/sh0827.tcw').map(s => s.id), ['JTWC-08P-2026']);   // the season of the file is not the year of the id
  assert.deepEqual(keptFor(old, 'https://www.metoc.navy.mil/jtwc/products/io0126.tcw').map(s => s.id), ['JTWC-01B-2026']);
  assert.deepEqual(keptFor(old, 'https://www.metoc.navy.mil/jtwc/products/wp0926.tcw'), []);
  assert.deepEqual(keptFor(old, 'al142024').map(s => s.id), ['NHC-AL142024']); assert.deepEqual(keptFor(old, ''), []); assert.deepEqual(keptFor([], 'ep142024'), []);
});
