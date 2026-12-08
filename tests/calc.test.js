// Run with: node tests/calc.test.js
const assert = require('assert');
const C = require('../js/calc.js');
const close = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b}`);

// Surface area and gallons per inch
close(C.surfaceArea({ shape: 'rectangle', length: 32, width: 16 }), 512, 1e-9, 'rect');
close(C.surfaceArea({ shape: 'round', diameter: 20 }), Math.PI * 100, 1e-9, 'round');
close(C.surfaceArea({ shape: 'oval', length: 30, width: 15 }), Math.PI * 15 * 7.5, 1e-9, 'oval');
close(C.surfaceArea({ shape: 'kidney', length: 30, width: 12, width2: 16 }), 0.45 * 28 * 30, 1e-9, 'kidney');
close(C.surfaceArea({ shape: 'area', area: '450', spaArea: '50' }), 500, 1e-9, 'area + spa');
assert.strictEqual(C.surfaceArea({ shape: 'rectangle', length: 32 }), null, 'missing width');
close(C.gallonsPerInch(512), 319.2, 0.1, '512 sq ft -> ~319 gal per inch');

// Manual scan: 0.0115 in in 15 min = 1.104 in/day
const ctx = { gpi: C.gallonsPerInch(512), evap: 0.25, margin: 0.1 };
let r = C.scanResult({ dropIn: '0.0115', durationMin: 15 }, ctx);
close(r.totalIn, 1.104, 1e-6, 'in/day');
close(r.leakIn, 0.854, 1e-6, 'leak in/day');
close(r.leakGal, 0.854 * 319.2, 1, 'leak gal/day');
assert.ok(r.isLeak);

// Readings: trend recovers the true rate despite ripple and noise
const readings = C.sampleReadings(1.1, 15, 7);
r = C.scanResult({ readings }, ctx);
close(r.totalIn, 1.1, 0.06, 'fitted rate from noisy readings');
assert.strictEqual(r.source, 'readings');

// Rising water (auto-fill left on) counts as no loss
r = C.scanResult({ dropIn: '-0.005', durationMin: 15 }, ctx);
assert.ok(r.rising && r.totalIn === 0 && r.leakIn === 0);
// …but only a rise bigger than the leak line (evaporation + margin): +0.19 in/day reads as 0.00, not "retest"
r = C.scanResult({ dropIn: '-0.002', durationMin: 15 }, ctx);
assert.ok(!r.rising && r.totalIn === 0 && !r.isLeak);

// Pump patterns
const mk = (pump, inPerDay, extra) => Object.assign({ id: pump + inPerDay, pump, purpose: 'baseline', dropIn: String(inPerDay * 15 / 1440), durationMin: 15 }, extra);
const pool = { shape: 'rectangle', length: 32, width: 16 };
const S = { evaporation: 0.25, margin: 0.1 };
assert.strictEqual(C.analyze({ pool, scans: [mk('on', 1.1), mk('off', 0.45)] }, S).pattern, 'pressure');
assert.strictEqual(C.analyze({ pool, scans: [mk('on', 0.4), mk('off', 1.2)] }, S).pattern, 'suction');
assert.strictEqual(C.analyze({ pool, scans: [mk('on', 0.9), mk('off', 0.95)] }, S).pattern, 'structure');
assert.strictEqual(C.analyze({ pool, scans: [mk('on', 0.3), mk('off', 0.28)] }, S).pattern, 'none');
assert.strictEqual(C.analyze({ pool, scans: [mk('on', 0.9)] }, S).pattern, 'single');
assert.strictEqual(C.analyze({ pool, diagnosis: 'suction', scans: [mk('on', 1.1), mk('off', 0.45)] }, S).pattern, 'suction', 'override');
assert.strictEqual(C.analyze({ pool, diagnosis: 'hide', scans: [mk('on', 1.1), mk('off', 0.45)] }, S).pattern, null, 'hidden');

// Isolation rescans: resolved, second leak, unchanged
const on = mk('on', 1.1);
let a = C.analyze({ pool, scans: [on, mk('off', 0.45), mk('on', 0.28, { id: 'r1', purpose: 'isolation', compareTo: on.id })] }, S);
assert.strictEqual(a.steps[0].outcome, 'resolved');
assert.strictEqual(a.status, 'resolved');
a = C.analyze({ pool, scans: [on, mk('on', 0.6, { id: 'r2', purpose: 'isolation', compareTo: on.id })] }, S);
assert.strictEqual(a.steps[0].outcome, 'remaining');
close(a.steps[0].reduction, (0.85 - 0.35) / 0.85, 1e-6, 'reduction');
assert.strictEqual(a.status, 'remaining');
a = C.analyze({ pool, scans: [on, mk('on', 1.08, { id: 'r3', purpose: 'isolation', compareTo: on.id })] }, S);
assert.strictEqual(a.steps[0].outcome, 'unchanged');
// Isolation scan with no explicit baseline falls back to the latest same-pump baseline
a = C.analyze({ pool, scans: [on, mk('on', 0.28, { id: 'r4', purpose: 'isolation' })] }, S);
assert.strictEqual(a.steps[0].base.scan.id, on.id);

// No pool size: rates still work, gallons are null
a = C.analyze({ pool: {}, scans: [mk('on', 1.1)] }, S);
assert.strictEqual(a.worst.result.leakGal, null);
close(a.worst.result.leakIn, 0.85, 1e-9, 'leak in/day without size');

// Water added during a scan (level rose): left out of every conclusion, never read as "not leaking"
const up = (pump, inPerDay, extra) => mk(pump, -inPerDay, Object.assign({ id: 'up-' + pump + inPerDay }, extra));
a = C.analyze({ pool, scans: [up('on', 0.5), up('off', 0.6)] }, S);
assert.strictEqual(a.status, 'rising', 'every scan rose: test again, not "normal"');
assert.strictEqual(a.risen.length, 2);
assert.strictEqual(a.worst, null);
a = C.analyze({ pool, scans: [up('on', 0.5), mk('off', 1.2)] }, S);
assert.strictEqual(a.status, 'leak', 'a rising scan does not hide a real leak in another scan');
assert.strictEqual(a.worst.scan.pump, 'off');
assert.strictEqual(a.on, null, 'the rising pump-ON scan is not used for the pump pattern');
assert.strictEqual(a.pattern, 'single');
// a rescan never compares itself with a scan that had water added
const upOn = up('on', 0.5);
a = C.analyze({ pool, scans: [on, upOn, mk('on', 0.28, { id: 'r5', purpose: 'isolation', compareTo: upOn.id })] }, S);
assert.strictEqual(a.steps[0].base.scan.id, on.id);
// a rising rescan is ignored, so the test is still "leak", not "resolved"
a = C.analyze({ pool, scans: [on, up('on', 0.6, { purpose: 'isolation', compareTo: on.id })] }, S);
assert.strictEqual(a.steps.length, 0);
assert.strictEqual(a.status, 'leak');
// a rescan that rose a little (wind) held water: it counts as the fix working (scan 10, 3 Dec 2026)
a = C.analyze({ pool, scans: [on, up('on', 0.2, { purpose: 'isolation', compareTo: on.id })] }, S);
assert.strictEqual(a.steps.length, 1);
// manual entry: the iPhone pad has no minus key, so "Up" flips the sign
r = C.scanResult({ dropIn: '0.005', durationMin: 15, direction: 'up' }, ctx);
assert.ok(r.rising);
r = C.scanResult({ dropIn: '-0.005', durationMin: 15, direction: 'up' }, ctx);
assert.ok(r.rising, 'a typed minus with Up is still a rise');
r = C.scanResult({ dropIn: '0.002', durationMin: 15, direction: 'down' }, ctx);
assert.ok(!r.rising);

// Several bodies of water tested separately: each is analyzed on its own scans and size
{
  const spa = { id: 'spa1', body: 'Spa', shape: 'round', diameter: 7 };
  const test = {
    pool, otherBodies: [spa],
    scans: [mk('on', 1.1), mk('off', 0.45), mk('on', 0.27, { id: 's-on', bodyId: 'spa1' }), mk('off', 0.26, { id: 's-off', bodyId: 'spa1' })],
  };
  const all = C.analyzeAll(test, S);
  assert.deepStrictEqual(all.map((x) => x.body.id), ['main', 'spa1']);
  assert.strictEqual(all[0].a.status, 'leak');
  assert.strictEqual(all[0].a.done.length, 2, 'pool uses only pool scans');
  assert.strictEqual(all[1].a.status, 'normal', 'spa holds water');
  close(all[1].a.area, Math.PI * 3.5 * 3.5, 1e-9, 'spa area');
  assert.deepStrictEqual(all[1].a.done.map((x) => x.index), [2, 3], 'scan numbers stay as on the tech screen');
  assert.strictEqual(C.headlineBody(all).body.id, 'main', 'the leaking body leads');
  assert.strictEqual(C.analyze(test, S).body.id, 'main', 'default is the first body');
  // a scan pointing at a body that was removed falls back to the first
  assert.strictEqual(C.bodyIdOf({ bodyId: 'gone' }, test), 'main');
  // no extra bodies: exactly as before
  assert.strictEqual(C.analyzeAll({ pool, scans: [mk('on', 1.1)] }, S).length, 1);
  // a retest on one body beats "not leaking" on another for the headline
  const t2 = { pool, otherBodies: [spa], scans: [mk('on', 0.27), up('on', 0.6, { bodyId: 'spa1' })] };
  assert.strictEqual(C.headlineBody(C.analyzeAll(t2, S)).a.status, 'rising');
}

// Friendly rounding
assert.strictEqual(C.fmtGal(4.44), '4.4');
assert.strictEqual(C.fmtGal(47.6), '48');
assert.strictEqual(C.fmtGal(272.4), '270');
assert.strictEqual(C.fmtGal(8173), '8,170');

// Steadiness of recorded scans, and the "settled" light
{
  let seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; };
  // ~4.77 readings a second; level(t) in inches, higher = more water
  const make = (sec, level, every) => { const r = []; for (let t = 0; t <= sec; t += every || 0.21) r.push([Math.round(t * 100) / 100, level(t)]); return r; };
  const leak = (inPerDay) => (t) => -inPerDay * t / 86400;
  const codes = (q) => q.issues.map((x) => x.code + ':' + x.level).sort().join(' ');

  let q = C.scanQuality(make(900, (t) => leak(1)(t) + rnd() * 4e-6));
  assert.strictEqual(q.grade, 'good', 'clean scan ' + codes(q));
  assert.ok(q.thirds.every((r) => Math.abs(r - 1) < 0.02), 'thirds agree: ' + q.thirds);

  q = C.scanQuality(make(900, (t) => leak(1)(t) + rnd() * 0.006));
  assert.ok(q.issues.some((x) => x.code === 'bounce' && x.level === 'poor'), 'bouncy: ' + codes(q));

  // a bump at 5:00 that leaves the level moved is NOT smoothed over (a real windy pool drifts up and
  // back just like that): it's reported as a jump, so the tech can rescan
  q = C.scanQuality(make(900, (t) => leak(1)(t) + (t > 300 ? -0.003 : 0)));
  const j = q.issues.find((x) => x.code === 'jump');
  assert.ok(j && j.at >= 295 && j.at <= 340 && j.count === 1, 'bump at 5:00: ' + JSON.stringify(j));
  assert.strictEqual(q.grade, 'fair', 'one step: a note, not "rescan"');
  // several steps (a sticking float, or bumps) do say rescan
  q = C.scanQuality(make(900, (t) => leak(1)(t) - 0.003 * Math.floor(t / 200)));
  assert.strictEqual(q.grade, 'poor', 'several jumps: ' + codes(q));
  assert.ok(!q.issues.some((x) => x.code === 'bounce'), 'a bump is not bounce');

  // one glitch reading (seen on the LeakVue 2) is not a jump
  const g = make(900, leak(1)); g[2000][1] -= 0.07;
  q = C.scanQuality(g);
  assert.strictEqual(q.grade, 'good', 'single glitch ignored: ' + codes(q));

  // canister still catching up for the first couple of minutes
  q = C.scanQuality(make(900, (t) => leak(1)(t) + 0.008 * Math.exp(-t / 60)));
  assert.ok(q.issues.some((x) => x.code === 'settling' && x.level === 'poor'), 'settling: ' + codes(q));

  // a leak that gets going after a slow first minute (a system just switched on) is not "settling"
  q = C.scanQuality(make(900, (t) => -(t < 300 ? 1.5 * t : 450 + 3.5 * (t - 300)) / 86400));
  assert.ok(!q.issues.some((x) => x.code === 'settling'), 'slow start is not settling: ' + codes(q));

  // wind swings the rate between thirds (0.3 / 1.6 / 0.3 in/day, like the 3 Dec windy scan): no warning
  const swing = (t) => -(t < 300 ? 0.3 * t : t < 600 ? 90 + 1.6 * (t - 300) : 570 + 0.3 * (t - 600)) / 86400;
  q = C.scanQuality(make(900, swing));
  assert.strictEqual(q.grade, 'good', 'wind swings: ' + codes(q));

  // too close to call: the ± range straddles the leak line (0.35 in/day)
  const wobbly = make(600, (t) => leak(0.35)(t) + 0.0015 * Math.sin(t / 50) + rnd() * 2e-4);
  q = C.scanQuality(wobbly, { threshold: 0.35 });
  assert.ok(q.issues.some((x) => x.code === 'close' && x.level === 'poor'), 'close call: ' + codes(q));
  assert.ok(!C.scanQuality(make(600, (t) => leak(1)(t) + rnd() * 2e-4), { threshold: 0.35 }).issues.some((x) => x.code === 'close'), 'a clear leak is not close');

  // 20 s with no readings
  q = C.scanQuality(make(900, leak(1)).filter((p) => p[0] < 400 || p[0] > 420));
  assert.ok(q.issues.some((x) => x.code === 'gap' && x.level === 'fair' && Math.abs(x.at - 400) < 1), 'gap: ' + codes(q));

  // out of the testing zone
  assert.strictEqual(C.scanQuality(make(900, leak(1)), { skipped: 300 }).issues.find((x) => x.code === 'zone').level, 'poor');
  assert.strictEqual(C.scanQuality(make(900, leak(1)), { skipped: 2 }).issues.find((x) => x.code === 'zone').level, 'info');
  assert.strictEqual(C.scanQuality(make(900, leak(1)), { skipped: 2 }).grade, 'good');

  // too short to judge; short scans skip the thirds
  assert.strictEqual(C.scanQuality(make(20, leak(1))), null);
  assert.strictEqual(C.scanQuality(make(120, leak(1))).thirds, null);

  // settled light
  assert.strictEqual(C.settleCheck(make(30, leak(1))).state, 'checking');
  assert.strictEqual(C.settleCheck(make(70, leak(1))).state, 'settled');
  assert.strictEqual(C.settleCheck(make(70, (t) => 0.01 * Math.exp(-t / 60))).state, 'moving', 'catching up');
  // the staged unsettled canister (3 Dec 2026): rising about 3.5 in/day for its first two minutes
  assert.strictEqual(C.settleCheck(make(70, (t) => 3.5 * t / 86400 + rnd() * 2e-4, 1.23)).state, 'moving', 'slow catch-up');
  // a big real leak (2 in/day) still counts as settled
  assert.strictEqual(C.settleCheck(make(70, leak(2), 1.23)).state, 'settled');
  // wind slop that calm parts handles (±0.0005″) doesn't hold the light; real rocking does
  assert.strictEqual(C.settleCheck(make(70, (t) => leak(1)(t) + rnd() * 0.001)).state, 'settled');
  assert.strictEqual(C.settleCheck(make(70, (t) => leak(1)(t) + rnd() * 0.008)).state, 'bouncing');
  // slow mode (a reading every 1.2 s) still settles
  assert.strictEqual(C.settleCheck(make(70, leak(0.5), 1.23)).state, 'settled');
  // clock-time seconds (as the live light gets them) give the same answer
  const clock = make(70, leak(1)).map((p) => [p[0] + 1795000000, p[1] + 14.9]);
  const sc = C.settleCheck(clock);
  assert.strictEqual(sc.state, 'settled');
  assert.ok(Math.abs(sc.rate - 1) < 1e-3, 'rate with clock times ' + sc.rate);
  close(C.fitLine(clock).slope, -1 / 86400, 1e-12, 'fit with big numbers');
  console.log('steadiness tests passed');

  // Calm parts: a gust (40 s of sloshing, 0.003 in each way, lopsided so it drags the plain fit)
  const gust = make(900, (t) => leak(1)(t) + rnd() * 4e-5 + (t > 760 && t < 800 ? 0.003 * Math.sin(t * 1.3) + 0.004 : 0));
  let r = C.scanRate({ readings: gust });
  close(r.inPerDay, 1, 0.01, 'gust: calm-parts rate');
  assert.ok(r.calm && r.calm.excluded.length === 1 && r.calm.excluded[0][0] < 761 && r.calm.excluded[0][1] > 799, 'gust stretch left out ' + JSON.stringify(r.calm && r.calm.excluded));
  assert.ok(r.calm.enough);
  assert.ok(Math.abs(C.scanRate({ readings: gust, useAll: true }).inPerDay - 1) > 0.05, 'all readings: the gust spoils the rate');
  // Wind piling water up (field scan, 3 Dec 2026): on a pool that isn't losing water, the level rises
  // ~1.5 mil over 30 s and drifts back down over 5 minutes. That must not read as a leak.
  for (const at0 of [210, 400, 600]) {
    const pile = make(900, (t) => rnd() * 4e-5 + (t > at0 ? 0.0015 * Math.min(1, (t - at0) / 30) * Math.exp(-Math.max(0, t - at0 - 30) / 120) : 0));
    const rr = C.scanRate({ readings: pile });
    assert.ok(Math.abs(rr.inPerDay) < 0.15, 'wind pile-up at ' + at0 + ' s is not a leak: ' + rr.inPerDay);
  }
  // nothing disturbed: ordinary fit, no calm parts
  r = C.scanRate({ readings: make(900, (t) => leak(1)(t) + rnd() * 4e-5) });
  assert.strictEqual(r.calm, null);
  close(r.inPerDay, 1, 0.005, 'quiet scan');
  // a single spike reading changes nothing
  const sp = make(900, leak(1)); sp[2000][1] -= 0.07;
  assert.strictEqual(C.scanRate({ readings: sp }).calm, null, 'one spike is not a disturbance');
  // the sample test's simulated readings keep their rates
  for (const [v, seed] of [[0.45, 23], [1.1, 11], [0.27, 37]]) close(C.scanRate({ readings: C.sampleReadings(v, 15, seed) }).inPerDay, v, 0.03, 'sample ' + v);
  // mostly windy: not enough calm
  const windy = make(900, (t) => leak(1)(t) + (t > 120 && t < 800 ? 0.003 * Math.sin(t * 1.3) : 0));
  assert.strictEqual(C.calmParts(windy).enough, false, 'too windy to use');
  assert.strictEqual(C.scanQuality(windy).issues.find((x) => x.code === 'calm').level, 'poor');
  console.log('calm-parts tests passed');

  // Early stop. threshold = evaporation 0.2 + margin 0.1 = 0.3 in/day loss.
  const at = (rd, sec) => rd.filter((p) => p[0] <= sec);
  const T = { threshold: 0.3 };
  const big = make(900, (t) => leak(1.5)(t) + rnd() * 4e-5);
  assert.strictEqual(C.earlyStop(at(big, 120), T).state, 'wait', 'never before 4 minutes');
  let e = C.earlyStop(at(big, 260), T);
  assert.strictEqual(e.state, 'leak', 'a clear leak is certain at 4:20: ' + JSON.stringify(e));
  close(e.rate, 1.5, 0.05, 'early rate');
  assert.ok(e.plusMinus < 0.05);
  // surely leaking but the number still rough (level swinging over minutes): keep going (8 Dec 2026)
  e = C.earlyStop(at(make(900, (t) => leak(1.2)(t) + 0.0008 * Math.sin(2 * Math.PI * t / 150) + rnd() * 2e-4), 260), T);
  assert.strictEqual(e.state, 'leakRough', 'leaking, number not pinned yet: ' + JSON.stringify(e));
  e = C.earlyStop(at(make(900, (t) => leak(0.05)(t) + rnd() * 4e-5), 260), T);
  assert.strictEqual(e.state, 'normal', 'clearly within evaporation: ' + JSON.stringify(e));
  e = C.earlyStop(at(make(900, (t) => -leak(0.5)(t) + rnd() * 4e-5), 260), T);
  assert.strictEqual(e.state, 'rising', 'water going up');
  // right on the line with noisy rocking: keep going
  const closeCall = make(900, (t) => leak(0.3)(t) + 0.0006 * Math.sin(t / 9) + rnd() * 2e-4);
  e = C.earlyStop(at(closeCall, 300), T);
  assert.ok(['wait', 'close', 'changing'].includes(e.state), 'close call keeps going: ' + JSON.stringify(e));
  // a gust in the last few seconds: wait for calm
  const late = make(300, (t) => leak(1.5)(t) + (t > 290 ? 0.003 * Math.sin(t * 1.3) : 0));
  assert.strictEqual(C.earlyStop(late, T).state, 'disturbed');
  // still catching up (rate changing): not certain
  const catching = make(400, (t) => leak(1)(t) + 0.01 * Math.exp(-t / 150));
  assert.strictEqual(C.earlyStop(catching, T).state, 'changing', JSON.stringify(C.earlyStop(catching, T)));
  console.log('early-stop tests passed');
}

// Typed in as inches a day
{
  close(C.scanRate({ perDay: '0.14', durationMin: '15' }).inPerDay, 0.14, 1e-12, 'per day as typed');
  close(C.scanRate({ perDay: '0.14', direction: 'up' }).inPerDay, -0.14, 1e-12, 'up = water added');
  close(C.scanRate({ perDay: '-0.14' }).inPerDay, 0.14, 1e-12, 'a typed minus is just the down direction');
  close(C.scanRate({ perDay: '1.44', durationMin: '15' }).dropIn, 0.015, 1e-12, 'drop over the scan, for the straight-line graph');
  assert.strictEqual(C.scanRate({ perDay: '' }), null);
  console.log('per-day entry tests passed');
}
console.log('calc tests passed');
