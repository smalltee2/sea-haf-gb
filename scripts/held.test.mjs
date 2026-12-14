import test from 'node:test';
import assert from 'node:assert/strict';
import { HELD, logInnovation, transportFraction, transportWeight, buildSpatialIndex, backTrajectory, applyHeld, heldValue, components,
  fitSpeciesWeights, speciatedValue, evaluateLoroSpecies, scorePredictions, newStats, addStats, finStats, gate, kmBetween } from './held.mjs';

const near = (a, b, e = 1e-6) => assert.ok(Math.abs(a - b) <= e, `${a} vs ${b}`);

test('logInnovation: log ratio with the offset, null for missing or negative', () => {
  near(logInnovation(38, 18), Math.log(40 / 20));
  near(logInnovation(10, 10), 0);
  assert.equal(logInnovation(null, 5), null); assert.equal(logInnovation(5, -1), null);
});

test('transportFraction: dust + sea salt + half the ammonium sulphate over PM2.5, within 0..1', () => {
  near(transportFraction({ dusmass25: 10, sssmass25: 5, so4smass: 4, pm25: 40 }), (10 + 5 + 0.5 * 1.375 * 4) / 40);
  assert.equal(transportFraction({ dusmass25: 50, pm25: 20 }), 1);
  assert.equal(transportFraction({ pm25: 0 }), null);
  near(transportFraction({ pm25: 30 }), 0);
});

test('transportWeight: grows with lead and transport, capped at 0.8; default fTrans when missing', () => {
  near(transportWeight(0, 0).wLag, 0.2);
  near(transportWeight(10, 0.4).wLag, 0.2 + 0.25 + 0.1);
  near(transportWeight(72, 1).wLag, 0.8);
  near(transportWeight(4, null).wLag, 0.2 + 0.1 + 0.25 * HELD.fTransDefault);
  const w = transportWeight(5, 0.5); near(w.wLag + w.wEul, 1);
});

test('buildSpatialIndex: kernel mean shrunk by the prior, distance cut, leave-station-out', () => {
  const idx = buildSpatialIndex([{ lat: 13.75, lon: 100.5, r: 1, loc: 'a' }, { lat: 13.75, lon: 100.6, r: 1, loc: 'b' }, { lat: 20, lon: 100.5, r: -5, loc: 'far' }]);
  const q = idx.query(13.75, 100.55, 100);
  assert.equal(q.n, 2); assert.ok(q.est > 0.85 && q.est < 1, `est ${q.est}`);
  const lso = idx.query(13.75, 100.5, 100, { excludeLoc: 'a' }); assert.equal(lso.n, 1); assert.ok(lso.est < q.est + 1e-9);
  assert.equal(idx.query(-30, 20, 100).est, 0);
  // across the date line
  const dl = buildSpatialIndex([{ lat: 0, lon: 179.9, r: 1, loc: 'x' }]); assert.equal(dl.query(0, -179.9, 100).n, 1);
});

test('backTrajectory: a steady west wind brings air from the west; rain is added up along the path', () => {
  const t0 = Date.UTC(2026, 11, 14), L = 10, wind = () => [10, 0], rain = () => 2;
  const p = backTrajectory(10, 100, t0 + L * 3600e3, t0, wind, rain);
  assert.ok(p.ok); assert.equal(p.steps, 10); near(p.lat, 10, 1e-9);
  near(p.lon, 100 - 10 * 3600 * L / (111320 * Math.cos(10 * Math.PI / 180)), 1e-6); near(p.rainMm, 20, 1e-9);
  const q = backTrajectory(10, 100, t0 + 5 * 3600e3, t0, () => null); assert.equal(q.ok, false);
  // a wind that turns with latitude: RK2 is exact for a straight-line field with no curvature
  const r = backTrajectory(0, 0, t0 + 3600e3, t0, () => [0, -5]); near(r.lat, 5 * 3600 / 111320, 1e-9);
});

test('applyHeld: bounded log adjustment, decays with lead, washout, base after 72 h', () => {
  const a = applyHeld(20, { rEul: 0.5, rLag: 0.5, leadH: 1, fTrans: 0 });
  assert.ok(a.pm > 20); near(a.wLag, 0.225);
  near(a.adj, a.wEul * 0.5 * Math.exp(-1 / 24) + a.wLag * 0.5 * Math.exp(-1 / 36));
  const far = applyHeld(20, { rEul: 0.5, rLag: 0.5, leadH: 60, fTrans: 0 }); assert.ok(far.adj < a.adj);
  const wet = applyHeld(20, { rEul: 0, rLag: 1, leadH: 6, rainMm: 10 }), dry = applyHeld(20, { rEul: 0, rLag: 1, leadH: 6, rainMm: 0 }); assert.ok(wet.adj < dry.adj);
  near(applyHeld(20, { rEul: 9, rLag: 9, leadH: 1 }).adj, 1.8);
  assert.equal(applyHeld(20, { rEul: 1, rLag: 1, leadH: 73 }).pm, 20);
  assert.equal(heldValue(0, -1.8), 0);
});

test('components and speciated value add up to pm25 with unit weights', () => {
  const c = components({ dusmass25: 5, sssmass25: 1, so4smass: 4, pm25: 30 });
  near(c.so4, 5.5); near(c.rest, 30 - 5 - 1 - 5.5); near(speciatedValue(c, {}), 30);
});

test('fitSpeciesWeights: recovers known non-negative weights', () => {
  const rows = [];
  for (let k = 0; k < 400; k++) { const sp = { du: (k * 7) % 31, ss: (k * 3) % 11, so4: (k * 5) % 17, rest: 5 + (k * 11) % 23 }; rows.push({ obs: 0.5 * sp.du + 1 * sp.ss + 2 * sp.so4 + 1.5 * sp.rest, sp }); }
  const { w } = fitSpeciesWeights(rows, undefined, { ridge: 1e-6 });
  near(w.du, 0.5, 0.01); near(w.ss, 1, 0.02); near(w.so4, 2, 0.01); near(w.rest, 1.5, 0.01);
  const neg = fitSpeciesWeights(rows.map(r => ({ ...r, obs: Math.max(0, r.obs - 3 * r.sp.du) })), undefined, { ridge: 1e-6 }); assert.ok(neg.w.du >= 0);
});

test('evaluateLoroSpecies: passes when the same weights hold in every region, fails on noise', () => {
  const mk = (region, k) => { const sp = { du: (k * 7) % 31, ss: (k * 3) % 11, so4: (k * 5) % 17, rest: 5 + (k * 11) % 23 }; return { region, sp, obs: 0.5 * sp.du + sp.ss + 2 * sp.so4 + 1.5 * sp.rest }; };
  const rows = []; for (const g of ['A', 'B', 'C']) for (let k = 0; k < 120; k++) rows.push(mk(g, k + g.charCodeAt(0)));
  const ok = evaluateLoroSpecies(rows); assert.equal(ok.pass, true, ok.reason);
  const one = evaluateLoroSpecies(rows.filter(r => r.region === 'A')); assert.equal(one.pass, false);
});

test('scores: stats, daily means with at least 18 hours, the gate', () => {
  const s = newStats(); addStats(s, 40, 50); addStats(s, 10, 40); addStats(s, 50, 20); addStats(s, 5, 5);
  const f = finStats(s); assert.equal(f.hit, 1); assert.equal(f.fa, 1); assert.equal(f.miss, 1); near(f.csi, 1 / 3, 0.01); near(f.mae, (10 + 30 + 30 + 0) / 4);
  const t0 = Date.UTC(2026, 11, 10), rows = [];
  for (let h = 0; h < 24; h++) rows.push({ loc: 1, t: t0 + h * 3600e3, obs: 40, pred: { raw: 30, held: 38 }, region: 'Asia', lead: 1 });
  for (let h = 0; h < 10; h++) rows.push({ loc: 2, t: t0 + h * 3600e3, obs: 10, pred: { raw: 30, held: 12 }, region: 'Asia', lead: 1 });
  const S = scorePredictions(rows);
  assert.equal(S.hourly[1].World.raw.n, 34); assert.equal(S.daily[1].World.raw.n, 1); assert.equal(S.daily[1].Asia.held.hit, 1); assert.equal(S.daily[1].Asia.raw.miss, 1);
  assert.equal(gate(S.hourly[1].World.held, S.hourly[1].World.raw).pass, true);
  assert.equal(gate(S.hourly[1].World.raw, S.hourly[1].World.held).pass, false);
  near(kmBetween(0, 179.5, 0, -179.5), 111.19, 0.1);
});

test('geos_global ftCode: one byte of the transport fraction, 255 when missing', async () => {
  const { ftCode } = await import('./geos_global.mjs');
  assert.equal(ftCode(10, 0, 0, 20), 127); assert.equal(ftCode(40, 5, 0, 20), 254); assert.equal(ftCode(0, 0, 0, 20), 0);
  assert.equal(ftCode(1, 1, 1, 0), 255); assert.equal(ftCode(NaN, 1, 1, 20), 255);
});
