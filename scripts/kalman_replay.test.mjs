import test from 'node:test';
import assert from 'node:assert/strict';
import { kfStep, correct, readRows, replay, KF, ISSUE_H } from './kalman_replay.mjs';

const H = 3600e3, D0 = Date.UTC(2026, 11, 14);
const csv = rows => 't,loc,lat,lon,obs,b0,b1,b2,b3,b4,b5,b6,b7,b8,b9\n' + rows.map(r => r.join(',')).join('\n');
const iso = t => new Date(t).toISOString().slice(0, 16) + 'Z';

test('filter step and correction as in SEA-HAF', () => {
  const s = kfStep(null, Math.log(2), D0);
  assert.ok(s.b > 0.5 && s.b < Math.log(2));
  assert.equal(correct(9, 0, 0), 9);
  assert.ok(Math.abs(correct(9, Math.log(2), 0) - 19) < 1e-9);
  assert.ok(correct(9, Math.log(2), 48) < 19 && correct(9, Math.log(2), 48) > 9);   // fades with lead
  assert.equal(kfStep({ b: 1, P: 0.01, t: D0 }, 0, D0 + 49 * H).b < 0.5, true);     // restarted after 48 h
});

test('causal: a run is corrected only with values before its issue time, and only later hours are scored', () => {
  // a station always 2x the model (obs 19, model 9). Day 1: values every hour, model of run D0 (lead day 0).
  const rows = [];
    // three days, each hour with the run of its own day (lead day 1) and of the day before (lead day 2)
  for (let h = -23; h <= 47; h++) { const b = Array(10).fill(''); b[0] = 9; b[1] = 9; rows.push([iso(D0 + h * H), 'x', 13.7, 100.5, 19, ...b]); }
  const out = replay(readRows([csv(rows)]));
  // lead day 1: hours after 12 UTC of each run's own day (13..24 h of D0 - 1 and of D0, and of D0 + 1), corrected toward 19
  // with the filter fed by run D0 - 1 before D0's issue
  const l1 = out.lead[0];
  assert.equal(l1.n, 3 * (24 - ISSUE_H) - 1);   // the last day ends at 47 h
  assert.ok(l1.kalman.rmse < l1.raw.rmse);
  assert.equal(l1.raw.bias, -10);
  // lead day 2 (run D0 at its day 2) uses the same snapshot at D0 12 UTC
  assert.ok(out.lead[1].n > 0 && out.lead[1].kalman.rmse < out.lead[1].raw.rmse);
  assert.ok(out.region['Southeast Asia']);
});

test('the newest file wins for a duplicate station and time', () => {
  const t = iso(D0 + 14 * H), a = csv([[t, 'x', 0, 0, 5, 9]]), b = csv([[t, 'x', 0, 0, 7, 9]]);
  const r = readRows([a, b]); assert.equal(r.length, 1); assert.equal(r[0].obs, 7);
});
