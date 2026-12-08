/* Leakvue — the math. Pure functions, no DOM, so they can be checked in Node too.
 *
 * Units: feet for pool dimensions, inches for water level, minutes for scan length.
 * A scan's loss rate comes from LeakVue readings when present (least-squares trend, so ripples
 * don't skew it), otherwise from the drop the tech typed in.
 */
(function (root) {
  'use strict';

  const GAL_PER_CUBIC_FT = 7.48052;
  const GAL_PER_SQFT_INCH = GAL_PER_CUBIC_FT / 12; // ≈ 0.623 gallons per sq ft per inch
  const BATHTUB_GAL = 40;

  function num(v) {
    if (v === '' || v == null) return null;
    const n = typeof v === 'number' ? v : parseFloat(String(v).replace(/,/g, ''));
    return isFinite(n) ? n : null;
  }

  /** Water surface area in sq ft (pool + attached spa), or null if dimensions are missing. */
  function surfaceArea(pool) {
    if (!pool) return null;
    const L = num(pool.length);
    const W = num(pool.width);
    const W2 = num(pool.width2);
    const D = num(pool.diameter);
    const A = num(pool.area);
    let area = null;
    switch (pool.shape) {
      case 'rectangle': if (L && W) area = L * W; break;
      case 'oval': if (L && W) area = Math.PI * (L / 2) * (W / 2); break;
      case 'round': if (D) area = Math.PI * Math.pow(D / 2, 2); break;
      case 'kidney': if (L && W && W2) area = 0.45 * (W + W2) * L; break;
      case 'area': if (A) area = A; break;
      default: break;
    }
    if (area == null) return null;
    const spa = num(pool.spaArea);
    return area + (spa && spa > 0 ? spa : 0);
  }

  function gallonsPerInch(area) {
    return area == null ? null : area * GAL_PER_SQFT_INCH;
  }

  /** Least-squares line through [tSeconds, levelInches] pairs. */
  function fitLine(readings) {
    const n = readings.length;
    if (!n) return null;
    // Centred sums, so big times (clock seconds) or big levels don't swamp the tiny changes we measure.
    let mx = 0, my = 0;
    for (let i = 0; i < n; i++) { mx += readings[i][0]; my += readings[i][1]; }
    mx /= n; my /= n;
    let sxx = 0, sxy = 0, syy = 0;
    for (let i = 0; i < n; i++) {
      const dx = readings[i][0] - mx, dy = readings[i][1] - my;
      sxx += dx * dx; sxy += dx * dy; syy += dy * dy;
    }
    if (!sxx) return null;
    const slope = sxy / sxx;
    const intercept = my - slope * mx;
    let ssRes = 0;
    for (let i = 0; i < n; i++) {
      const e = readings[i][1] - my - slope * (readings[i][0] - mx);
      ssRes += e * e;
    }
    return { slope, intercept, r2: syy > 0 ? 1 - ssRes / syy : 1 };
  }

  const rateCache = new WeakMap();

  /** Raw rate for one scan: { inPerDay (positive = water going down), dropIn, durationMin, source } */
  function scanRate(scan) {
    const r = Array.isArray(scan.readings) ? scan.readings : null;
    if (r && r.length >= 3) {
      // Recorded scans are re-checked on every screen; remember the answer until readings change.
      const hit = rateCache.get(r);
      if (hit && hit.n === r.length && hit.useAll === !!scan.useAll) return hit.rate;
      const fit = fitLine(r);
      const spanSec = r[r.length - 1][0] - r[0][0];
      if (fit && spanSec > 0) {
        // Leave out wind gusts and bumps (calmParts) unless the tech asked to use every reading.
        const cp = calmParts(r);
        const use = scan.useAll || !cp || !cp.applied || !cp.segments.length
          ? (cp ? Object.assign({}, cp, { applied: false, slope: fit.slope, segments: [{ t0: r[0][0], t1: r[r.length - 1][0], intercept: fit.intercept }], excluded: [], calmSec: spanSec, share: 1, enough: true }) : null)
          : cp;
        const slope = use ? use.slope : fit.slope;
        const u = use ? rateWithUncertainty(r, use) : null;
        const rate = {
          inPerDay: -slope * 86400,
          dropIn: -slope * spanSec,
          durationMin: spanSec / 60,
          source: 'readings',
          fit: use && use.applied ? { slope, intercept: use.segments[0].intercept, r2: fit.r2 } : fit,
          calm: use && use.applied ? use : null,
          calmFound: !!(cp && cp.applied),   // disturbances were found (even if the tech chose to use all)
          plusMinus: u ? u.plusMinus : null,
        };
        rateCache.set(r, { n: r.length, useAll: !!scan.useAll, rate });
        return rate;
      }
    }
    // Typed in as inches a day (the LeakVue app's ~24 hr number; owner, 29 Nov 2026: everything is per day).
    const perDay = num(scan.perDay);
    if (perDay != null) {
      const rate = scan.direction === 'up' ? -Math.abs(perDay) : Math.abs(perDay);
      const mins = num(scan.durationMin) > 0 ? num(scan.durationMin) : 15;
      return { inPerDay: rate, dropIn: (rate / 1440) * mins, durationMin: mins, source: 'manual', fit: null };
    }
    // Older scans: the drop over the scan, typed in.
    let drop = num(scan.dropIn);
    const dur = num(scan.durationMin);
    if (drop == null || !dur || dur <= 0) return null;
    // The iPhone number pad has no minus key, so a rise is entered as a size plus "Up".
    if (scan.direction === 'up') drop = -Math.abs(drop);
    return { inPerDay: (drop / dur) * 1440, dropIn: drop, durationMin: dur, source: 'manual', fit: null };
  }

  /** A clear rise: the whole ± range above the start and more than `line` in/day (the leak line). */
  function isRising(rate, plusMinus, line) {
    return rate < 0 && (plusMinus == null || rate + plusMinus < 0) && -rate > (line || 0);
  }

  /** Split a scan's loss into normal evaporation and leak, in inches/day and gallons/day. */
  function scanResult(scan, ctx) {
    const rate = scanRate(scan);
    if (!rate) return null;
    const total = Math.max(0, rate.inPerDay);
    const evapIn = Math.min(total, ctx.evap);
    const leakIn = Math.max(0, total - ctx.evap);
    const g = (inch) => (ctx.gpi == null ? null : inch * ctx.gpi);
    return Object.assign({}, rate, {
      // Rising only when clearly so: the whole ± range above the start AND a rise bigger than the leak
      // line (evaporation + margin), so a leak and a rise need the same size to count. A small rise
      // (wind piling water up; scan 10 of 3 Dec 2026 read +0.23 ±0.21 where ALD said +0.08 and the pool
      // held) reads as 0.00, within normal evaporation.
      rising: isRising(rate.inPerDay, rate.plusMinus, ctx.evap + ctx.margin),
      totalIn: total,
      evapIn,
      leakIn,
      totalGal: g(total),
      evapGal: g(evapIn),
      leakGal: g(leakIn),
      isLeak: leakIn > ctx.margin,
    });
  }

  /**
   * Interpret the latest pump-ON and pump-OFF baseline scans.
   *  none      – both within normal evaporation
   *  pressure  – loses more with the pump running
   *  suction   – loses more with the pump off
   *  structure – about the same either way
   *  single    – only one baseline so far (leak present)
   */
  function pumpPattern(on, off, margin) {
    if (on && off) {
      const a = on.result.leakIn;
      const b = off.result.leakIn;
      const hi = Math.max(a, b);
      if (hi <= margin) return 'none';
      if (Math.abs(a - b) <= Math.max(margin, 0.25 * hi)) return 'structure';
      return a > b ? 'pressure' : 'suction';
    }
    const one = on || off;
    if (!one) return null;
    return one.result.leakIn <= margin ? 'none' : 'single';
  }

  /** Full analysis of a test visit. */
  /**
   * Every body of water in a test. The first is test.pool (id 'main'), so tests from before there
   * could be several keep working; a separately tested spa, fountain etc. go in test.otherBodies.
   */
  function bodiesOf(test) {
    const main = Object.assign({}, test.pool || {}, { id: 'main' });
    return [main].concat((test.otherBodies || []).filter((b) => b && b.id && b.id !== 'main'));
  }
  /** Which body a scan belongs to (anything unknown counts as the first). */
  function bodyIdOf(scan, test) {
    const id = scan && scan.bodyId;
    return id && (test.otherBodies || []).some((b) => b.id === id) ? id : 'main';
  }

  /** Full analysis of one body of water (the first one unless `body` is given). */
  function analyze(test, settings, body) {
    settings = settings || {};
    body = body || bodiesOf(test)[0];
    const area = surfaceArea(body);
    const gpi = gallonsPerInch(area);
    const evapSetting = num(test.conditions && test.conditions.evaporation);
    const evap = evapSetting != null ? Math.max(0, evapSetting) : (num(settings.evaporation) != null ? num(settings.evaporation) : 0.25);
    const margin = num(settings.margin) != null ? Math.max(0, num(settings.margin)) : 0.1;
    const ctx = { gpi, evap, margin };

    // Scan numbers stay the same as on the tech screen, even when only one body's scans are used.
    const scans = (test.scans || [])
      .map((scan, index) => ({ scan, index }))
      .filter((x) => bodyIdOf(x.scan, test) === body.id)
      .map((x) => Object.assign(x, { result: scanResult(x.scan, ctx) }));
    const done = scans.filter((x) => x.result);
    // A scan where the level went UP had water added (auto-fill, hose, rain, spillover from another
    // body of water). It says nothing about a leak, so it's left out of every conclusion.
    const risen = done.filter((x) => x.result.rising);
    const valid = done.filter((x) => !x.result.rising);
    const baselines = valid.filter((x) => x.scan.purpose !== 'isolation');
    const latest = (pump) => {
      const list = baselines.filter((x) => x.scan.pump === pump);
      return list.length ? list[list.length - 1] : null;
    };
    const on = latest('on');
    const off = latest('off');
    const autoPattern = pumpPattern(on, off, margin);
    const override = test.diagnosis || '';
    const pattern = override === 'hide' ? null : (override || autoPattern);

    let worst = null;
    baselines.forEach((x) => { if (!worst || x.result.leakIn > worst.result.leakIn) worst = x; });

    const steps = valid.filter((x) => x.scan.purpose === 'isolation').map((x) => {
      let base = valid.find((y) => y.scan.id === x.scan.compareTo) || null;
      if (!base) base = latest(x.scan.pump) || worst;
      const before = base ? base.result.leakIn : null;
      const after = x.result.leakIn;
      const resolved = after <= margin;
      const reduction = before ? Math.max(0, Math.min(1, (before - after) / before)) : null;
      let outcome;
      if (resolved) outcome = 'resolved';
      else if (reduction != null && reduction < 0.1) outcome = 'unchanged';
      else outcome = 'remaining';
      return Object.assign({}, x, { base, before, after, resolved, reduction, outcome });
    });

    const last = steps.length ? steps[steps.length - 1] : null;
    let status;
    if (!done.length) status = 'pending';
    else if (!valid.length) status = 'rising'; // every scan had water added: test again
    else if (last) status = last.resolved ? 'resolved' : 'remaining';
    else status = worst && worst.result.isLeak ? 'leak' : 'normal';

    return {
      body, area, gpi, evap, margin,
      evapGal: gpi == null ? null : evap * gpi,
      scans, done, valid, risen, baselines, on, off, worst, steps,
      autoPattern, pattern, status,
      rangeDiffers: !!(on && off && autoPattern !== 'structure' && autoPattern !== 'none'),
    };
  }

  /** Each body of water analyzed on its own scans: [{ body, a }]. */
  function analyzeAll(test, settings) {
    return bodiesOf(test).map((body) => ({ body, a: analyze(test, settings, body) }));
  }

  /**
   * The one body that answers "how did the test come out?" for a list row or a headline:
   * a leaking body first (the fastest loss), then one that needs a retest, then not leaking.
   */
  function headlineBody(all) {
    const leaking = all.filter((x) => ['leak', 'resolved', 'remaining'].includes(x.a.status));
    if (leaking.length) return leaking.sort((p, q) => q.a.worst.result.totalIn - p.a.worst.result.totalIn)[0];
    return all.find((x) => x.a.status === 'rising') || all.find((x) => x.a.status === 'normal') || all[0];
  }

  /* ---------- friendly numbers ---------- */

  function roundGal(g) {
    if (g == null || !isFinite(g)) return null;
    if (g < 10) return Math.round(g * 10) / 10;
    if (g < 100) return Math.round(g);
    if (g < 1000) return Math.round(g / 5) * 5;
    return Math.round(g / 10) * 10;
  }

  function fmtGal(g) {
    const r = roundGal(g);
    return r == null ? '—' : r.toLocaleString(undefined, { maximumFractionDigits: 1 });
  }

  function fmtIn(inch, digits) {
    if (inch == null || !isFinite(inch)) return '—';
    return inch.toLocaleString(undefined, { minimumFractionDigits: digits == null ? 2 : digits, maximumFractionDigits: digits == null ? 2 : digits });
  }

  function bathtubs(galPerDay) {
    return galPerDay == null ? null : galPerDay / BATHTUB_GAL;
  }

  /** Simulated LeakVue readings, used only by the clearly-labelled sample test. */
  function sampleReadings(inPerDay, minutes, seed) {
    let s = seed || 1;
    const rand = () => { s = (s * 16807) % 2147483647; return (s - 1) / 2147483646; };
    const gauss = () => Math.sqrt(-2 * Math.log(rand() || 1e-9)) * Math.cos(2 * Math.PI * rand());
    const out = [];
    const step = 5;
    for (let t = 0; t <= minutes * 60; t += step) {
      const level = -(inPerDay / 86400) * t + 0.00025 * gauss() + 0.0003 * Math.sin((2 * Math.PI * t) / 47);
      out.push([t, Math.round(level * 1e5) / 1e5]);
    }
    return out;
  }

  /* ---------- How steady were the readings? ----------
   * A leak doesn't change speed in 15 minutes, and the stilling well damps waves, so a good scan is a
   * straight line with a little fuzz. What spoils one: air in the tube or the sun warming it (the rate
   * drifts), the canister still catching up with the pool (the start is off), a bump (a sudden step),
   * wind or pump vibration (bounce), the float leaving the testing zone, or the phone losing the
   * readings for a while. Thresholds are first guesses from the owner's captures; tune them here. */
  const QUALITY = {
    bin: 2,               // seconds; readings are grouped and the median taken, so one glitch can't count
    jumpIn: 0.001,        // a step this big within one bin (≈40× a 1 in/day leak) = a jump
    bounceFair: 0.0004,   // typical scatter (in) around the trend line
    bouncePoor: 0.0012,
    gapSec: 5,            // no readings for longer than this = a gap
    // The rate in each third of a scan is only used to spot a canister still catching up. On the windy
    // 3 Dec 2026 scans the thirds differed by up to 1.7 in/day on scans whose answers were all right,
    // so "the rate changed" is no longer reported (the ± on the rate covers wind). The start differed
    // from the rest by at most 0.85 in/day on real scans and by 4 in/day on the unsettled canister.
    settlingStart: 1.5,   // in/day between the first third and the rest = still catching up
    minSpanForRate: 180,  // seconds; shorter scans are too short to split in thirds
    // Settled light, tuned on the 3 Dec 2026 field logs (windy day). A 30-s window swung ±4 in/day on
    // settled pools (wind), so it could neither pass them nor catch the staged unsettled canister
    // (scan 9: rising ~3.5 in/day for its first 2 minutes). Over 60 s settled pools stay under
    // 2.5 in/day almost all the time, and the unsettled canister read "moving" from 55 to 115 s.
    // The old 0.0006″ bounce limit kept windy pools amber for minutes although calm parts measured
    // them fine; 0.0015″ only flags real rocking.
    settleWindow: 60,     // seconds of readings the "settled" light looks at
    settleMinSpan: 50,
    settleMaxRate: 2.5,   // in/day; faster than this over a minute = the canister is still catching up
    settleSpread: 0.0015, // in; scatter of the 2-second medians around the trend
  };

  function median(xs) {
    const s = xs.slice().sort((a, b) => a - b);
    const m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }

  /** Readings grouped into `sec`-second bins: [[mean t, median level]]. One glitch can't move a median. */
  function binMedians(readings, sec) {
    const groups = new Map();
    const t0 = readings[0][0];
    for (const [t, v] of readings) {
      const k = Math.floor((t - t0) / sec);
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push([t, v]);
    }
    return Array.from(groups.values()).map((g) => [g.reduce((a, p) => a + p[0], 0) / g.length, median(g.map((p) => p[1]))]);
  }

  const lossPerDay = (fit) => -fit.slope * 86400;

  /**
   * Steadiness of a recorded scan.
   * Returns null when there are too few readings, else
   * { grade: 'good'|'fair'|'poor', issues: [{ code, level: 'info'|'fair'|'poor', at?, value? }],
   *   bounceIn, thirds: [in/day…] | null }
   * extra.skipped = out-of-zone readings left out while recording; extra.threshold = the leak line
   * (evaporation + margin): a ± range that straddles it is too close to call.
   * Tuned on the 3 Dec 2026 field scans (owner: "more accurate and efficient, not confusing"): the grade
   * only drops for things that can change the answer, so a tech isn't sent to rescan a good result.
   */
  function scanQuality(all, extra) {
    if (!Array.isArray(all) || all.length < 10) return null;
    const Q = QUALITY;
    const t0 = all[0][0];
    const span = all[all.length - 1][0] - t0;
    if (!(span >= 30)) return null;
    const issues = [];
    const add = (code, level, more) => issues.push(Object.assign({ code, level }, more || {}));
    // Gusts and bumps that calmParts leaves out are reported once, and the rest is judged on the calm
    // readings (steps lined up), the same readings the rate comes from.
    const cp = extra && extra.useAll ? null : calmParts(all);
    const calmUsed = !!(cp && cp.applied && cp.segments.length);
    if (cp && cp.applied) add('calm', cp.enough ? 'info' : 'poor', { excluded: cp.excluded, calmSec: cp.calmSec });
    const readings = calmUsed ? calmReadings(all, cp) : all;
    const n = readings.length;
    if (n < 10) return { grade: 'poor', issues, bounceIn: null, thirds: null, plusMinus: null };
    const fit = fitLine(readings);
    if (!fit) return null;

    // Bounce: typical reading-to-reading jitter (median-based, so a few glitches don't count, and a
    // one-off jump or a slow drift doesn't either; those have their own checks below).
    const diffs = [];
    for (let i = 1; i < n; i++) diffs.push(Math.abs(readings[i][1] - readings[i - 1][1]));
    const jitter = (1.4826 * median(diffs)) / Math.SQRT2;
    // …plus slower rocking (a float swinging every few seconds): each 2-second median against the
    // average of its neighbours within 4 seconds either side (trend allowed for). A one-off step only
    // touches the few bins next to it, so the median over the whole scan ignores it.
    const bins = binMedians(readings, Q.bin);
    const sway = bins.map((b, i) => {
      const nb = bins.slice(Math.max(0, i - 2), i + 3).filter((_, k) => k !== Math.min(i, 2));
      const local = nb.reduce((a, x) => a + x[1] - fit.slope * (x[0] - b[0]), 0) / nb.length;
      return Math.abs(b[1] - local);
    });
    const bounceIn = Math.max(jitter, 1.4826 * median(sway));
    const bouncy = bounceIn > Q.bounceFair;
    if (bounceIn > Q.bouncePoor) add('bounce', 'poor', { value: bounceIn });
    else if (bouncy) add('bounce', 'fair', { value: bounceIn });

    // Jumps: a 2-second median that steps away from the one before by more than the trend explains.
    const jumps = [];
    for (let i = 1; i < bins.length; i++) {
      const step = bins[i][1] - bins[i - 1][1] - fit.slope * (bins[i][0] - bins[i - 1][0]);
      if (Math.abs(step) > Q.jumpIn) jumps.push({ at: bins[i][0] - t0, value: step });
    }
    // A bump is one or two jumps; dozens on a bouncy scan are just the bounce. Real scans with nobody
    // near the canister had single 2-mil steps (wind or the float sticking) and still gave the right
    // answer, so one step is 'fair'; several are 'poor'.
    if (jumps.length && !(bouncy && jumps.length > 3)) add('jump', jumps.length > 2 ? 'poor' : 'fair', Object.assign({ count: jumps.length }, jumps[0]));

    // Gaps: stretches with no readings.
    for (let i = 1; i < all.length; i++) {
      const dt = all[i][0] - all[i - 1][0];
      if (dt > Q.gapSec) add('gap', dt > span * 0.1 ? 'poor' : 'fair', { at: all[i - 1][0] - t0, value: dt });
    }

    // Out of the testing zone.
    const skipped = (extra && extra.skipped) || 0;
    if (skipped) {
      const share = skipped / (n + skipped);
      add('zone', share > 0.05 ? 'poor' : share > 0.01 ? 'fair' : 'info', { value: skipped });
    }

    // Still catching up? Compare the first third of the scan with the rest.
    let thirds = null;
    if (span >= Q.minSpanForRate) {
      thirds = [0, 1, 2].map((k) => {
        const part = readings.filter((p) => p[0] >= t0 + (k * span) / 3 && p[0] <= t0 + ((k + 1) * span) / 3);
        const f = part.length >= 3 ? fitLine(part) : null;
        return f ? lossPerDay(f) : null;
      });
      if (thirds.every((r) => r != null)) {
        // A canister catching up adds movement at the start, so the first third moves MORE than the
        // rest. A start that moved less (8 Dec 2026: floor system just switched on, 1.6 then 3.6 in/day)
        // is the leak getting going, not the canister.
        const rest = (thirds[1] + thirds[2]) / 2;
        const startOff = thirds[0] - rest;
        if (Math.abs(startOff) > Q.settlingStart && Math.abs(thirds[0]) > Math.abs(rest)) add('settling', 'poor', { value: startOff });
      } else thirds = null;
    }

    // Too close to call: the rate's ± range has the leak line inside it (wind on a short scan).
    // Uses the same rate and ± the scan shows (scanRate), so the note and the number agree.
    if (extra && extra.threshold != null) {
      const u = scanRate({ readings: all, useAll: extra.useAll });
      if (u && u.plusMinus != null && u.inPerDay - u.plusMinus < extra.threshold && u.inPerDay + u.plusMinus > extra.threshold) {
        add('close', 'poor', { rate: u.inPerDay, plusMinus: u.plusMinus, threshold: extra.threshold });
      }
    }

    const grade = issues.some((x) => x.level === 'poor') ? 'poor' : issues.some((x) => x.level === 'fair') ? 'fair' : 'good';
    // When too much was disturbed, that line already covers the jumps (the bounce line still says how much).
    const tooDisturbed = issues.some((x) => x.code === 'calm' && x.level === 'poor');
    return { grade, issues: tooDisturbed ? issues.filter((x) => x.code !== 'jump') : issues, bounceIn, thirds };
  }

  /**
   * Is the canister settled, so the tech can press Test? points = recent [[tSec, inches]], newest last.
   * { state: 'checking', wait } | { state: 'moving', rate } | { state: 'bouncing', spread } | { state: 'settled', rate }
   */
  function settleCheck(points) {
    const Q = QUALITY;
    if (!Array.isArray(points) || !points.length) return { state: 'checking', wait: Q.settleMinSpan };
    const tEnd = points[points.length - 1][0];
    const recent = points.filter((p) => p[0] >= tEnd - Q.settleWindow);
    const span = tEnd - recent[0][0];
    if (recent.length < 5 || span < Q.settleMinSpan) return { state: 'checking', wait: Math.ceil(Q.settleMinSpan - span) };
    const fit = fitLine(recent);
    if (!fit) return { state: 'checking', wait: 1 };
    const rate = lossPerDay(fit);
    const bins = binMedians(recent, Q.bin);
    const res = bins.map((b) => b[1] - (fit.slope * b[0] + fit.intercept));
    const spread = Math.max.apply(null, res) - Math.min.apply(null, res);
    if (Math.abs(rate) > Q.settleMaxRate) return { state: 'moving', rate };
    if (spread > Q.settleSpread) return { state: 'bouncing', spread };
    return { state: 'settled', rate };
  }

  /* ---------- Calm parts: measure around a gust or a bump instead of redoing the scan ----------
   * A gust sloshes the pool and rocks the float: 2-second medians that rock against their neighbours.
   * We leave those stretches out (plus some settling time after) and fit ONE straight line through the
   * calm readings that are left.
   * Level steps are NOT taken out (changed 3 Dec 2026). On real windy pools the level drifts up and back
   * down by a mil or two over minutes (wind piling water up), and treating each rise as a "step" while
   * keeping the slow fall afterwards turned a not-leaking pool (ALD 0.00 in/day) into -0.38 in/day.
   * A step that stays (a bumped canister) is reported by scanQuality as a jump instead, so the tech
   * can rescan. */
  const CALM = {
    swayFloor: 0.0004,  // in; a 2-s median this far from its neighbours is disturbed…
    swayTimes: 6,       // …or this many times the scan's own typical sway (≈ 4 standard deviations)
    swayCap: 0.0012,    // …but rocking past this always counts, even if it lasts most of the scan
    padBefore: 4,       // seconds left out before a disturbance…
    padAfter: 30,       // …and after it, while the pool and canister calm down
    minSegSec: 30,      // calm stretches shorter than this aren't used
    minShare: 0.5,      // at least half the scan must be calm…
    minCalmSec: 240,    // …and at least 4 minutes of it (or 60% of a shorter scan)
    blockSec: 60,       // residuals averaged in 60-s blocks for the ± (wind moves the level over minutes)
    spread: 3,          // ± = 3 standard errors (2, plus half again for few blocks and wind)
  };

  /**
   * { applied, slope, segments: [{ t0, t1, intercept }], excluded: [[t0, t1]], calmSec, spanSec, share, enough }
   * applied = false when nothing was disturbed (then it is the ordinary fit). null if too few readings.
   */
  function calmParts(readings) {
    if (!Array.isArray(readings) || readings.length < 10) return null;
    const n = readings.length;
    const t0 = readings[0][0], tEnd = readings[n - 1][0];
    const span = tEnd - t0;
    if (!(span >= 30)) return null;
    const fit0 = fitLine(readings);
    if (!fit0) return null;
    const plain = { applied: false, slope: fit0.slope, segments: [{ t0, t1: tEnd, intercept: fit0.intercept }], excluded: [], calmSec: span, spanSec: span, share: 1, enough: true };

    const bins = binMedians(readings, QUALITY.bin);
    if (bins.length < 6) return plain;
    const sway = bins.map((b, i) => {
      const nb = bins.slice(Math.max(0, i - 2), i + 3).filter((_, k) => k !== Math.min(i, 2));
      return Math.abs(b[1] - nb.reduce((a, x) => a + x[1] - fit0.slope * (x[0] - b[0]), 0) / nb.length);
    });
    const lim = Math.max(CALM.swayFloor, Math.min(CALM.swayCap, CALM.swayTimes * median(sway)));
    // A real gust lasts several seconds: count rocking only when a neighbouring window rocks too.
    // A step only counts if the level stays moved (3 windows after vs 3 before), so one spike can't.
    const bad = [];
    bins.forEach((b, i) => {
      const rocking = sway[i] > lim && ((i > 0 && sway[i - 1] > lim / 2) || (i + 1 < bins.length && sway[i + 1] > lim / 2));
      if (rocking) bad.push(b[0]);
    });
    if (!bad.length) return plain;

    // Disturbed intervals, padded and merged
    const excluded = [];
    for (const tb of bad) {
      const a = Math.max(t0, tb - QUALITY.bin / 2 - CALM.padBefore), z = Math.min(tEnd, tb + QUALITY.bin / 2 + CALM.padAfter);
      const last = excluded[excluded.length - 1];
      if (last && a <= last[1]) last[1] = Math.max(last[1], z);
      else excluded.push([a, z]);
    }
    // Calm stretches = what's left, if long enough
    const segs = [];
    let from = t0;
    for (const [a, z] of excluded.concat([[tEnd + 1, tEnd + 1]])) {
      const to = Math.min(a, tEnd);
      if (to - from >= CALM.minSegSec) segs.push({ t0: from, t1: to });
      from = z;
    }
    // One straight line through every calm reading (one slope, one level)
    const parts = segs.filter((s) => readings.filter((p) => p[0] >= s.t0 && p[0] <= s.t1).length >= 5);
    const calmPts = readings.filter((p) => parts.some((s) => p[0] >= s.t0 && p[0] <= s.t1));
    const calmSec = parts.reduce((a, s) => a + (s.t1 - s.t0), 0);
    const enough = calmSec >= Math.min(CALM.minCalmSec, 0.6 * span) && calmSec >= CALM.minShare * span;
    const fit = calmPts.length >= 3 ? fitLine(calmPts) : null;
    if (!parts.length || !fit) return Object.assign({}, plain, { applied: true, excluded, calmSec: 0, share: 0, enough: false, segments: [] });
    return {
      applied: true, slope: fit.slope, excluded,
      segments: parts.map((s) => ({ t0: s.t0, t1: s.t1, intercept: fit.intercept })),
      calmSec, spanSec: span, share: calmSec / span, enough,
    };
  }

  /** The readings in the calm stretches (the gusts left out), as measured. */
  function calmReadings(readings, cp) {
    if (!cp || !cp.applied || !cp.segments.length) return readings;
    return readings.filter((p) => cp.segments.some((s) => p[0] >= s.t0 && p[0] <= s.t1));
  }

  /**
   * The loss rate (in/day, positive = going down) and how sure we are: ± covers about 95% (2 standard
   * errors). Residuals are averaged in 10-s blocks first, since a float that rocks every few seconds
   * gives readings that aren't independent. null if too few readings.
   */
  function rateWithUncertainty(readings, cp) {
    cp = cp || calmParts(readings);
    if (!cp || !cp.segments.length) return null;
    const blocks = []; // [t, mean residual, segment]
    cp.segments.forEach((s, k) => {
      const groups = new Map();
      for (const p of readings) {
        if (p[0] < s.t0 || p[0] > s.t1) continue;
        const key = Math.floor((p[0] - s.t0) / CALM.blockSec);
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(p);
      }
      groups.forEach((g) => {
        const t = g.reduce((a, p) => a + p[0], 0) / g.length;
        const r = g.reduce((a, p) => a + p[1] - (s.intercept + cp.slope * p[0]), 0) / g.length;
        blocks.push([t, r, k]);
      });
    });
    // One line through all the calm stretches: two numbers fitted (slope and level).
    const dof = blocks.length - 2;
    if (dof < 3) return { rate: -cp.slope * 86400, plusMinus: null, calm: cp };
    const mt = blocks.reduce((a, b) => a + b[0], 0) / blocks.length;
    const sxx = blocks.reduce((a, b) => a + (b[0] - mt) * (b[0] - mt), 0);
    const s2 = blocks.reduce((a, b) => a + b[1] * b[1], 0) / dof;
    const se = Math.sqrt(s2 / sxx);
    return { rate: -cp.slope * 86400, plusMinus: CALM.spread * se * 86400, calm: cp };
  }

  /* ---------- Early stop: end the scan once the answer is certain ----------
   * opts.threshold = the loss (in/day) above which it's a leak: evaporation + margin, as in scanResult.
   * Certain = at least opts.minSec (4 min) in, enough calm readings, the rate not changing, and the
   * whole ± range on one side of the line (or clearly rising). It answers leaking / not leaking as soon
   * as that's sure; it doesn't wait to pin the number down (owner, 3 Dec 2026: faster scans are the goal).
   * Tuned on the 3 Dec 2026 windy field scans: with 60-s blocks and ±3 SE every call was right and the
   * ALD number was inside the ±, called at 3–8 min instead of 10–15. Earlier (10-s blocks, 2 SE) one
   * of them would have been called "normal" at 3:00 on a 0.79 in/day leak.
   * { state: 'wait'|'disturbed'|'changing'|'close'|'leakRough'|'leak'|'normal'|'rising', rate, plusMinus, wait }
   * leakRough = surely leaking, but the ± is still too wide to report the number. */
  // leakPm / leakShare (8 Dec 2026): a leak is only called once its ± is within max(0.2 in/day, 30% of
  // the rate). The first scan of 8 Dec was called "leak" at 4:10 showing -1.17 ±0.54; it ran on to
  // -0.42 (ALD -0.43): level drops came in steps a few minutes apart, so 4 minutes over-read it 3×.
  // The number of a leak goes in the report, so it has to be right; a "not leaking" call needs no
  // number and stays fast. Replayed on the 10 real scans: that scan now runs its full time (near the
  // line), two leaks are called a minute or two later (8:10 → 9:10, 5:50 → 8:10), the rest unchanged.
  const EARLY = { minSec: 240, precision: 0.05, fade: 0.3, leakPm: 0.2, leakShare: 0.3 };
  function earlyStop(readings, opts) {
    opts = opts || {};
    const minSec = opts.minSec || EARLY.minSec;
    if (!Array.isArray(readings) || readings.length < 10) return { state: 'wait', wait: minSec };
    const span = readings[readings.length - 1][0] - readings[0][0];
    const u = rateWithUncertainty(readings);
    const base = u ? { rate: u.rate, plusMinus: u.plusMinus } : {};
    if (span < minSec) return Object.assign({ state: 'wait', wait: Math.ceil(minSec - span) }, base);
    if (!u || u.plusMinus == null) return Object.assign({ state: 'wait', wait: 0 }, base);
    const cp = u.calm;
    const tEnd = readings[readings.length - 1][0];
    if (!cp.enough || (cp.excluded.length && cp.excluded[cp.excluded.length - 1][1] > tEnd - 5)) return Object.assign({ state: 'disturbed' }, base);
    // Rate changing? Compare the second half with the whole.
    const half = calmReadings(readings, cp).filter((p) => p[0] >= readings[0][0] + span / 2);
    const fh = half.length >= 10 ? fitLine(half) : null;
    if (fh && Math.abs(-fh.slope * 86400 - u.rate) > Math.max(2 * u.plusMinus, EARLY.precision * 2)) return Object.assign({ state: 'changing' }, base);
    // Still catching up (canister settling): the rate in each third keeps easing off the same way.
    // Wind makes thirds jump around, but not in a steady fade like this.
    const calm = calmReadings(readings, cp);
    const third = span / 3;
    const tr = [0, 1, 2].map((k) => {
      const pts = calm.filter((p) => p[0] >= readings[0][0] + k * third && p[0] <= readings[0][0] + (k + 1) * third);
      return pts.length >= 10 ? -fitLine(pts).slope * 86400 : null;
    });
    if (tr.every((v) => v != null)) {
      const fading = (tr[0] > tr[1] && tr[1] > tr[2]) || (tr[0] < tr[1] && tr[1] < tr[2] && tr[0] < 0);
      if (fading && Math.abs(tr[0] - tr[2]) > Math.max(EARLY.fade, 0.5 * Math.abs(tr[0]))) return Object.assign({ state: 'changing' }, base);
    }
    const T = opts.threshold != null ? opts.threshold : 0.3;
    if (isRising(u.rate, u.plusMinus, T)) return Object.assign({ state: 'rising' }, base);
    if (u.rate - u.plusMinus > T) {
      // Leaking for sure; call it once the number is good enough for the report.
      const pinned = u.plusMinus <= Math.max(EARLY.leakPm, EARLY.leakShare * Math.abs(u.rate));
      return Object.assign({ state: pinned ? 'leak' : 'leakRough' }, base);
    }
    if (u.rate + u.plusMinus < T) return Object.assign({ state: 'normal' }, base);
    return Object.assign({ state: 'close' }, base);
  }

  const api = {
    GAL_PER_SQFT_INCH, BATHTUB_GAL, QUALITY, CALM, EARLY, scanQuality, settleCheck, calmParts, calmReadings, rateWithUncertainty, earlyStop,
    num, surfaceArea, gallonsPerInch, fitLine, scanRate, scanResult, pumpPattern, analyze,
    bodiesOf, bodyIdOf, analyzeAll, headlineBody,
    roundGal, fmtGal, fmtIn, bathtubs, sampleReadings,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) { root.LV = root.LV || {}; root.LV.calc = api; }
})(typeof window !== 'undefined' ? window : null);
