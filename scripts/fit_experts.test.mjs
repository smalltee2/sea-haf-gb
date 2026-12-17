import test from 'node:test';
import assert from 'node:assert/strict';
import { readPairs, withFit, EX } from './experts.mjs';
import { fit } from './fit_experts.mjs';

// days of hourly values at 8 stations (centred 2.1 below the old 45 so the cases sit the same way about HIGH = 35.4 as they did about 37.5): the raw model is (obs + 1) / 3 - 1, and the error moves slowly from day to day
function logs(nDays, drift = 0.3) {
  const t0 = Date.parse('2026-12-01T00:00:00Z'), lines = ['t,loc,lat,lon,obs,b0,b1,b2,b3,b4,b5,b6,b7,b8,b9'];
  for (let h = 1; h <= nDays * 24; h++) for (let s = 0; s < 8; s++) {
    const t = t0 + h * 3600e3, obs = 42.9 + 30 * Math.sin(h / 7 + s), f = 3 * (1 + drift * Math.sin(h / 90)), m = (obs + 1) / f - 1;
    lines.push([new Date(t).toISOString(), 'L' + s, 18.7 + s * 0.05, 98.9, obs.toFixed(2), ...Array(10).fill(m.toFixed(3))].join(','));
  }
  return [lines.join('\n')];
}

test('fit_experts: too few scored days -> nothing fitted, SEA-HAF constants stay', () => {
  const r = fit(readPairs(logs(12)), { eta: [1] });
  assert.equal(r.pass, false); assert.equal(r.cfg, undefined); assert.match(r.note, /needed/);
  assert.equal(withFit(r), EX);
});

test('fit_experts: fits on the earlier days, judged on the later days only; a passing fit is used by experts.mjs', () => {
  const r = fit(readPairs(logs(26, 0)), { clip: [Math.LN2, Math.log(5)], 'kf.Q': [0.02, 0.1] });
  assert.ok(r.cfg && r.days >= 14, JSON.stringify(r.note));
  assert.ok(r.fitDays < r.testDays);
  // a factor of 3 needs more than the limit of SEA-HAF (ln 2): the wider limit is fitted and better on the test days
  assert.equal(r.cfg.clip, +Math.log(5).toFixed(4));
  assert.equal(r.pass, true, JSON.stringify(r.test));
  assert.ok(r.test.fitted.rmse < r.test.seahaf.rmse && r.test.fitted.hits >= r.test.seahaf.hits);
  const p = withFit(r); assert.equal(p.clip, r.cfg.clip); assert.equal(p.kf.R, EX.kf.R); assert.equal(p.windows, EX.windows);
  assert.equal(withFit({ ...r, pass: false }), EX);
});

test('fit_experts: better RMSE and more hours caught but more false alarms on the test days -> no pass', () => {
  const r = fit(readPairs(logs(26, 0.3)), { clip: [Math.LN2, Math.log(5)] });
  assert.ok(r.test.fitted.rmse < r.test.seahaf.rmse && r.test.fitted.far > r.test.seahaf.far);
  assert.equal(r.pass, false); assert.equal(withFit(r), EX);
});
