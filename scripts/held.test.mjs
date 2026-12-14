import test from 'node:test';
import assert from 'node:assert/strict';
import { HELD, HELD_DEFAULTS, logInnovation, transportFraction, transportWeight, buildSpatialIndex, backTrajectory, applyHeld, heldValue, components,
  speciesBounds, fitSpeciesWeights, applySpeciesWeights, evaluateLoroSpecies, scorePredictions, newStats, addStats, finStats, gate, kmBetween, SPECIES } from './held.mjs';

const near = (a, b, e = 1e-6) => assert.ok(Math.abs(a - b) <= e, `${a} vs ${b}`);

test('logInnovation: log ratio with the offset, null for missing or negative', () => {
  near(logInnovation(38, 18), Math.log(40 / 20));
  near(logInnovation(10, 10), 0);
  assert.equal(logInnovation(null, 5), null); assert.equal(logInnovation(5, -1), null);
});

test('HELD_DEFAULTS: days 1-5, 2-degree cells, HELD is the same object', () => {
  assert.equal(HELD, HELD_DEFAULTS); assert.equal(HELD.maxLeadH, 120); assert.equal(HELD.cellDeg, 2); assert.equal(HELD.high, 35.4);
});

test('transportFraction: dust + sea salt + half the ammonium sulphate over PM2.5, within 0..1', () => {
  near(transportFraction({ dusmass25: 10, sssmass25: 5, so4smass: 4, pm25: 40 }), (10 + 5 + 0.5 * 1.375 * 4) / 40);
  assert.equal(transportFraction({ dusmass25: 50, pm25: 20 }), 1);
  near(transportFraction({ carb: 10, inorg: 4, dust: 4, salt: 2 }), (4 + 2 + 2) / 20);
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
  // days 4-5: no cut, the adjustment keeps decaying toward 0; after 120 h the base
  const d4 = applyHeld(20, { rEul: 1, rLag: 1, leadH: 96, fTrans: 0 }); assert.ok(d4.adj > 0 && d4.adj < far.adj);
  assert.equal(applyHeld(20, { rEul: 1, rLag: 1, leadH: 121 }).pm, 20);
  assert.equal(applyHeld(20, { rEul: 1, rLag: 1, leadH: 0 }).pm, 20); assert.equal(applyHeld(null, { leadH: 1 }).pm, null);
  // one component alone
  const e = applyHeld(20, { rEul: 0.5, rLag: -0.5, leadH: 2, mode: 'eul' }), l = applyHeld(20, { rEul: 0.5, rLag: -0.5, leadH: 2, mode: 'lag' });
  assert.equal(e.wLag, 0); assert.equal(l.wLag, 1); assert.ok(e.adj > 0 && l.adj < 0);
  assert.equal(heldValue(0, -1.8), 0);
});

test('components: four groups adding up to pm25, scaled down when dust + sea salt + inorganic exceed it', () => {
  const c = components({ dusmass25: 5, sssmass25: 1, so4smass: 4, pm25: 30 });
  near(c.inorg, 5.5); near(c.dust, 5); near(c.salt, 1); near(c.carb, 30 - 5 - 1 - 5.5);
  near(SPECIES.reduce((s, k) => s + c[k], 0), 30);
  const over = components({ dusmass25: 30, sssmass25: 10, so4smass: 0, pm25: 20 });
  near(over.dust, 15); near(over.salt, 5); near(over.carb, 0); assert.equal(components({ pm25: NaN }), null);
});

test('speciesBounds: natural locks carbon and inorganic at 1, anthro_floor keeps them >= 1', () => {
  assert.deepEqual(speciesBounds('natural'), [[1, 1], [1, 1], [0.25, 1], [0.25, 1]]);
  assert.deepEqual(speciesBounds('anthro_floor'), [[1, 1.75], [1, 1.75], [0.25, 1], [0.25, 1]]);
  assert.equal(speciesBounds().length, 4); assert.ok(speciesBounds('free').every(([lo, hi]) => lo < 1 && hi > 1));
  assert.throws(() => speciesBounds('x'));
});

test('applySpeciesWeights: unit weights give pm25 back; array or object weights', () => {
  const c = components({ dusmass25: 5, sssmass25: 1, so4smass: 4, pm25: 30 });
  near(applySpeciesWeights(c, [1, 1, 1, 1]), 30); near(applySpeciesWeights(c, {}), 30);
  near(applySpeciesWeights(c, [1, 1, 0.5, 1]), 27.5); near(applySpeciesWeights(c, { dust: 0.5 }), 27.5); assert.equal(applySpeciesWeights(null, [1, 1, 1, 1]), null);
});

const synth = (w, n = 400, region = 'A', off = 0) => { const rows = [];
  for (let k = 0; k < n; k++) { const q = k + off, comp = { carb: 5 + (q * 11) % 23, inorg: (q * 5) % 17, dust: (q * 7) % 31, salt: (q * 3) % 11 };
    rows.push({ obs: applySpeciesWeights(comp, w), comp, region, loc: `${region}${q % 5}`, t: Date.UTC(2026, 11, 1) + (q % 24) * 3600e3 }); } return rows; };

test('fitSpeciesWeights: recovers weights in free mode; bounds hold in natural and anthro_floor; ridge pulls to 1', () => {
  const rows = synth([1.5, 1.2, 0.5, 0.8]);
  const f = fitSpeciesWeights(rows, { mode: 'free', reg: 1e-6 }).w; near(f[0], 1.5, 0.02); near(f[1], 1.2, 0.02); near(f[2], 0.5, 0.02); near(f[3], 0.8, 0.03);
  const n = fitSpeciesWeights(rows, { mode: 'natural', reg: 1e-6 }).w; assert.equal(n[0], 1); assert.equal(n[1], 1); assert.ok(n[2] >= 0.25 && n[2] <= 1 && n[3] >= 0.25 && n[3] <= 1);
  const a = fitSpeciesWeights(rows, { mode: 'anthro_floor', reg: 1e-6 }).w; assert.ok(a[0] >= 1 && a[0] <= 1.75 && a[1] >= 1); near(a[2], 0.5, 0.05);
  // an observed value lower than the model everywhere cannot pull carbon below 1 in anthro_floor
  const lo = fitSpeciesWeights(synth([0.5, 0.5, 0.5, 0.5]), { mode: 'anthro_floor', reg: 1e-6 }).w; assert.equal(lo[0], 1); assert.equal(lo[1], 1);
  const strong = fitSpeciesWeights(rows, { mode: 'free', reg: 100 }).w; assert.ok(strong.every(v => Math.abs(v - 1) < 0.05));
  assert.deepEqual(fitSpeciesWeights([]).w, [1, 1, 1, 1]);
  // region balance: a region with many stations does not outweigh one with few
  const big = synth([1, 1, 0.25, 1], 400, 'Big'), small = synth([1, 1, 1, 1], 40, 'Small').map(r => ({ ...r, loc: 'S1' }));
  const wb = fitSpeciesWeights([...big, ...small], { mode: 'natural', reg: 1e-6 }).w[2], wu = fitSpeciesWeights([...big, ...small].map(r => ({ ...r, region: 'one' })), { mode: 'natural', reg: 1e-6 }).w[2];
  assert.ok(wb > wu, `${wb} vs ${wu}`);
});

test('evaluateLoroSpecies: passes when the same weights hold in every region, else [1, 1, 1, 1]', () => {
  const rows = [...synth([1, 1, 0.4, 0.6], 200, 'A'), ...synth([1, 1, 0.4, 0.6], 200, 'B', 7), ...synth([1, 1, 0.4, 0.6], 200, 'C', 13)];
  const ok = evaluateLoroSpecies(rows, { mode: 'natural' }); assert.equal(ok.pass, true, ok.reason); assert.ok(ok.w[2] < 1);
  assert.ok(ok.pooled.cand.rmse < ok.pooled.raw.rmse); assert.ok(ok.daily.raw && ok.daily.cand); assert.equal(Object.keys(ok.regions).length, 3);
  const one = evaluateLoroSpecies(rows.filter(r => r.region === 'A')); assert.equal(one.pass, false); assert.deepEqual(one.w, [1, 1, 1, 1]);
  // the raw model already right: no gain, so the raw weights
  const flat = evaluateLoroSpecies([...synth([1, 1, 1, 1], 100, 'A'), ...synth([1, 1, 1, 1], 100, 'B', 3)]); assert.equal(flat.pass, false); assert.deepEqual(flat.w, [1, 1, 1, 1]);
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
  assert.equal(gate({ rmse: 1, hit: 5, far: 0.1, csi: 0.3 }, { rmse: 2, hit: 5, far: 0.1, csi: 0.4 }).pass, false);
  near(kmBetween(0, 179.5, 0, -179.5), 111.19, 0.1);
});

test('geos_global spCodes: one byte per group fraction (dust, sea salt, inorganic), 255 when missing', async () => {
  const { spCodes } = await import('./geos_global.mjs');
  assert.deepEqual(spCodes(10, 0, 0, 20), [127, 0, 0]); assert.deepEqual(spCodes(0, 2, 4, 22), [0, 23, 64]);
  assert.deepEqual(spCodes(40, 10, 0, 20), [203, 51, 0]);   // scaled down to add up to pm25
  assert.deepEqual(spCodes(1, 1, 1, 0), [255, 255, 255]); assert.deepEqual(spCodes(NaN, 1, 1, 20), [255, 255, 255]);
});
