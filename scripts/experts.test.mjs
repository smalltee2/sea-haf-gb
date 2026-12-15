import test from 'node:test';
import assert from 'node:assert/strict';
import { readPairs, replay, EX, METHODS } from './experts.mjs';
import { readRows, replay as kReplay } from './kalman_replay.mjs';

// 12 days of hourly values at 6 stations near Bangkok: the raw model is half of (obs + 1), every lead the same
function logs() {
  const t0 = Date.parse('2026-12-01T00:00:00Z'), head = 't,loc,lat,lon,obs,b0,b1,b2,b3,b4,b5,b6,b7,b8,b9', lines = [head];
  for (let h = 1; h <= 12 * 24; h++) for (let s = 0; s < 6; s++) {
    const t = t0 + h * 3600e3, obs = 40 + 20 * Math.sin(h / 5 + s), m = (obs + 1) / 2 - 1;
    lines.push([new Date(t).toISOString(), 'L' + s, 13.7 + s * 0.1, 100.5, obs.toFixed(2), ...Array(10).fill(m.toFixed(3))].join(','));
  }
  return [lines.join('\n')];
}

test('experts: read once per station and time, sorted', () => {
  const P = readPairs([...logs(), logs()[0]]);
  assert.equal(P.n, 12 * 24 * 6); assert.equal(P.st.length, 6);
  for (let i = 1; i < P.n; i++) assert.ok(P.T[i] >= P.T[i - 1]);
});

test('experts: a constant factor is learned causally, the ensemble beats the raw model', () => {
  const out = replay(readPairs(logs()), { ...EX, warmDays: 4 });
  const raw = out.lead.raw[0], ens = out.lead.ens[0], st = out.lead.station[0];
  assert.ok(raw.n > 0 && raw.n === ens.n);
  assert.deepEqual(Object.keys(out.lead), METHODS);
  assert.ok(st.rmse < 0.25 * raw.rmse, `station ${st.rmse} vs raw ${raw.rmse}`);
  assert.ok(ens.rmse < 0.5 * raw.rmse, `ens ${ens.rmse} vs raw ${raw.rmse}`);
  assert.ok(ens.hits > raw.hits);
  const w = out.weights['Southeast Asia'][0]; assert.ok(w.base < 0.2, JSON.stringify(w));
});

test('experts: nothing is scored before its issue time or in the warm-up', () => {
  const P = readPairs(logs()), out = replay(P, { ...EX, warmDays: 4 });
  for (const day of out.days.keys()) assert.ok(day >= Date.parse('2026-12-05T00:00:00Z') - 864e5);
  const all = replay(P, { ...EX, warmDays: 0 });
  // lead day 1 of a run: only the hours after 12 UTC of its own day, 12 of 24 (13-24 h), 12 runs, 6 stations
  assert.equal(all.lead.raw[0].n, 12 * 12 * 6);
});

test('experts: raw and Kalman scores are those of kalman_replay.mjs on the same logs', () => {
  const t = logs(), a = replay(readPairs(t), { ...EX, warmDays: 0 }), k = kReplay(readRows(t));
  for (let d = 0; d < 3; d++) { assert.equal(a.lead.raw[d].n, k.lead[d].n); assert.equal(a.lead.raw[d].rmse, k.lead[d].raw.rmse); assert.equal(a.lead.kalman[d].rmse, k.lead[d].kalman.rmse); }
});
