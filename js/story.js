/* Leakvue — turns the numbers into plain-English pieces used by both the tech screen and the
   homeowner report, so they always say the same thing. */
(function () {
  'use strict';
  const LV = window.LV;
  const C = LV.catalog;
  const K = LV.calc;

  function pumpLabel(pump) { return C.label(C.pumps, pump) || 'Pump ?'; }

  /** "Pool", "Spa", or "Spa 2" when two bodies have the same kind. */
  function bodyName(test, id) {
    const all = K.bodiesOf(test);
    const b = all.find((x) => x.id === id) || all[0];
    const kind = b.body || 'Pool';
    const same = all.filter((x) => (x.body || 'Pool') === kind);
    return same.length > 1 ? kind + ' ' + (same.indexOf(b) + 1) : kind;
  }
  /** "Pump on", "Entire system", "Water feature pump on"… */
  function settingLabel(scan) { return C.conditionOf(scan).short; }

  function scanName(x) {
    const s = x.scan;
    let name = 'Scan ' + (x.index + 1) + ' · ' + settingLabel(s);
    if (s.purpose === 'isolation') name += ' · ' + (s.isolated ? s.isolated + ' isolated' : 'rescan');
    return name;
  }

  /** Bar rows for the baseline (non-isolation) scans. */
  function baselineRows(a) {
    const counts = {};
    const key = (x) => C.conditionOf(x.scan).id;
    a.baselines.forEach((x) => { counts[key(x)] = (counts[key(x)] || 0) + 1; });
    return a.baselines.map((x) => ({
      label: settingLabel(x.scan),
      note: counts[key(x)] > 1 ? 'scan ' + (x.index + 1) : '',
      result: x.result,
      x,
    }));
  }

  function stepRows(step) {
    const rows = [];
    if (step.base) rows.push({ label: 'Before', note: settingLabel(step.base.scan).toLowerCase(), result: step.base.result });
    rows.push({ label: 'After isolating ' + (step.scan.isolated || 'the line'), note: settingLabel(step.scan).toLowerCase(), result: step.result });
    return rows;
  }

  function amount(result, kind) {
    if (result[kind + 'Gal'] != null) return K.fmtGal(result[kind + 'Gal']) + ' gallons a day';
    return K.fmtIn(result[kind + 'In']) + ' inches a day';
  }

  /** Outcome of one isolation rescan: { tone: ok|warn|info, badge, text } */
  function stepText(step) {
    const what = step.scan.isolated || 'that line';
    if (step.outcome === 'resolved') {
      return {
        tone: 'ok',
        badge: 'Leak accounted for',
        text: 'With ' + what + ' isolated, the pool stopped losing more than normal evaporation. That was the leak.',
      };
    }
    if (step.outcome === 'unchanged') {
      return {
        tone: 'info',
        badge: 'Not in ' + what,
        text: 'Isolating ' + what + ' made little difference, so the leak is somewhere else.',
      };
    }
    const pct = step.reduction != null ? Math.round(step.reduction * 100) : null;
    return {
      tone: 'warn',
      badge: 'Another leak likely',
      text: 'With ' + what + ' isolated, the pool still loses about ' + amount(step.result, 'leak') +
        (pct != null ? ' (' + pct + '% less than before)' : '') +
        '. That means there is likely a second leak, so testing continues.',
    };
  }

  /** The headline and stat tiles for the summary card. */
  function headline(a, settings) {
    if (!a.done.length) return { kind: 'pending', sentence: 'No scans recorded yet.' };
    const w = a.worst && a.worst.result;
    if (!w || !w.isLeak) {
      return {
        kind: 'normal',
        big: 'Normal',
        unit: '',
        sentence: 'Your pool’s water loss is within normal evaporation. We did not measure a leak.',
        stats: [],
        week: w ? w.totalIn * 7 : null,
      };
    }
    const qual = a.rangeDiffers ? 'up to' : 'about';
    const stats = [];
    let big, unit, sentence;
    if (w.leakGal != null) {
      big = K.fmtGal(w.leakGal);
      unit = 'gallons a day';
      sentence = 'Your pool is losing ' + qual + ' ' + big + ' gallons of water a day to a leak, on top of normal evaporation.';
      stats.push({ value: K.fmtGal(w.leakGal * 30), label: 'gallons a month' });
      const tubs = K.bathtubs(w.leakGal);
      stats.push({ value: tubs >= 10 ? String(Math.round(tubs)) : (Math.round(tubs * 10) / 10).toString(), label: 'bathtubs of water a day' });
      const cost = K.num(settings.waterCost);
      if (cost) {
        const month = (w.leakGal * 30 / 1000) * cost;
        stats.push({ value: '$' + (month >= 100 ? Math.round(month / 5) * 5 : Math.round(month)).toLocaleString(), label: 'a month in water*' });
      }
    } else {
      big = K.fmtIn(w.leakIn);
      unit = 'inches a day';
      sentence = 'Your pool is losing ' + qual + ' ' + big + ' inches of water a day to a leak, on top of normal evaporation.';
      stats.push({ value: K.fmtIn(w.leakIn * 7, 1) + '″', label: 'a week from the leak' });
    }
    return { kind: 'leak', big, unit, sentence, stats, week: w.totalIn * 7, evapWeek: a.evap * 7, worst: a.worst };
  }

  function pattern(a) {
    return a.pattern ? C.patterns[a.pattern] : null;
  }

  function roundTubs(n) {
    if (n >= 10) return String(Math.round(n));
    const r = Math.round(n * 2) / 2; // halves read easier than tenths
    return r === Math.floor(r) ? String(r) : (Math.floor(r) || '') + '½';
  }
  /** A daily loss written the industry way: -1.10″ (owner, 27 Nov 2026). */
  function signedIn(totalIn) {
    return (totalIn > 0 ? '-' : '') + K.fmtIn(Math.abs(totalIn)) + '″';
  }
  function partDetail(name) {
    return (C.plain.parts[String(name || '').trim().toLowerCase()] || '');
  }

  /**
   * The homeowner report in plain words.
   * { kind: pending|normal|leak, qual, big, unit, lines[], where: { title, spot, detail, why } | null }
   */
  function plain(a, settings, body) {
    const thing = C.plain.things[body] || 'pool';
    if (!a.done.length) return { kind: 'pending', thing, lines: [], where: null };
    if (a.status === 'rising') {
      const r = C.plain.retest;
      return { kind: 'retest', thing, verdict: r.verdict, lines: r.lines.slice(), where: null, short: '' };
    }
    const w = a.worst && a.worst.result;
    if (!w || !w.isLeak) {
      const n = C.plain.normal;
      return {
        kind: 'normal',
        thing,
        verdict: n.verdict.replace('{thing}', thing),
        pre: n.pre,
        big: w && w.totalIn > 0 ? signedIn(w.totalIn) : null,
        unit: 'inches a day',
        lines: n.lines.map((l) => l.replace('{thing}', thing)
          .replace('{week}', w && w.totalIn > 0 ? K.fmtIn(w.totalIn * 7, 1) : '')),
        where: null,
        short: C.plain.short.noLeak,
      };
    }

    // Inches a day is the standard (owner, 27 Nov 2026): the big number is how fast the water level
    // drops, the same figure the LeakVue reports. Gallons only when the size was entered.
    const out = { kind: 'leak', thing, qual: a.rangeDiffers ? 'Up to' : 'About', lines: [] };
    out.big = signedIn(w.totalIn);
    out.unit = 'inches a day';
    out.lines.push('Normal evaporation is only about ' + K.fmtIn(a.evap) + ' inches a day.');
    if (w.leakGal != null) {
      const tubs = K.bathtubs(w.leakGal);
      out.lines.push('The leak alone is about ' + K.fmtGal(w.leakGal) + ' gallons a day' +
        (tubs >= 0.75 ? ', about ' + roundTubs(tubs) + ' bathtub' + (tubs < 1.25 ? '' : 's') + ' of water.' : '.'));
      const cost = K.num(settings.waterCost);
      if (cost) {
        const month = (w.leakGal * 30 / 1000) * cost;
        out.lines.push('About $' + (month >= 100 ? Math.round(month / 5) * 5 : Math.round(month)).toLocaleString() +
          ' a month on your water bill.');
      }
    }
    out.lines.push('Your water level drops about ' + K.fmtIn(w.totalIn * 7, 1) + ' inches a week.');

    const last = a.steps.length ? a.steps[a.steps.length - 1] : null;
    if (a.status === 'resolved' && last) {
      const name = last.scan.isolated || 'the line we closed off';
      out.where = {
        title: 'We found where it’s leaking',
        spot: name,
        detail: partDetail(name) ? 'That’s ' + partDetail(name) + '.' : '',
        why: 'When we closed it off, the leak stopped.',
      };
    } else if (a.status === 'remaining' && last) {
      const name = last.scan.isolated || 'that line';
      out.where = {
        title: 'We’re narrowing it down',
        spot: '',
        detail: last.outcome === 'unchanged'
          ? 'Closing off the ' + name.toLowerCase() + ' made no difference, so the leak is somewhere else. We’re still looking.'
          : 'Closing off the ' + name.toLowerCase() + ' slowed the leak but didn’t stop it, so there is likely a second leak. We’re still looking.',
        why: '',
      };
    } else if (a.pattern && C.plain.where[a.pattern]) {
      const p = C.plain.where[a.pattern];
      out.where = { title: 'Where it’s most likely leaking', spot: p.spot, detail: '', why: p.why };
    } else {
      out.where = null;
    }
    // One short line for the wide ServiceTitan picture.
    if (a.status === 'resolved' && last) out.short = 'Found in: ' + (last.scan.isolated || 'the line we closed off').toLowerCase();
    else if (a.status === 'remaining') out.short = C.plain.short.remaining;
    else if (a.pattern && C.plain.short[a.pattern]) out.short = C.plain.short[a.pattern];
    else out.short = '';
    return out;
  }

  /**
   * One little graph per test for the homeowner report (owner's layout, 27 Nov 2026): a title like
   * "Pool on", the water level during that test, and the amount below in red (leak) or green.
   * Scans where water was being added are left out. In the order the tech ran them.
   * [{ title, inches (loss a day), leak, points: [[seconds, levelChangeInches]], seconds }]
   */
  /** The title techs use for a scan: "Pool on", "Spa off", "Return lines closed off". With a pool and spa
   *  tested separately, on/off scans say which one: "Pool only on", "Spa only off" (owner's wording). */
  function scanTitle(test, scan, multi) {
    if (scan.purpose === 'isolation') return (scan.isolated || 'A line') + ' closed off';
    const id = C.conditionOf(scan).id;
    const name = bodyName(test, K.bodyIdOf(scan, test));
    if (multi && (id === 'on' || id === 'off')) return name + ' only ' + id;
    return (C.plain.scanTitles[id] || '{body}').replace('{body}', name);
  }
  const isMulti = (test, settings) => K.analyzeAll(test, settings).filter((x) => x.a.done.length).length > 1;

  /**
   * Lines to paste into the ServiceTitan report, one per scan in the order they were run (owner's format):
   *   Pool only on: -0.97" Leaking!
   *   Spa only off: -0.19" Within normal evaporation range
   * Plain " (not ″) so it pastes cleanly anywhere.
   */
  function copyLines(test, settings) {
    const multi = isMulti(test, settings);
    const rows = [];
    K.analyzeAll(test, settings).forEach(({ a }) => {
      a.done.forEach((x) => {
        const r = x.result;
        const title = scanTitle(test, x.scan, multi);
        let text;
        if (r.rising) text = '+' + K.fmtIn(-r.inPerDay) + '" Water level went up (water being added), retest';
        else text = (r.totalIn > 0 ? '-' : '') + K.fmtIn(r.totalIn) + '" ' + (r.isLeak ? 'Leaking!' : 'Within normal evaporation range');
        rows.push({ index: x.index, line: title + ': ' + text });
      });
    });
    return rows.sort((p, q) => p.index - q.index).map((r) => r.line);
  }

  function scanBlocks(test, settings) {
    const blocks = [];
    const multi = isMulti(test, settings);
    K.analyzeAll(test, settings).forEach(({ a }) => {
      a.valid.forEach((x) => {
        const s = x.scan;
        const title = scanTitle(test, s, multi);
        const r = x.result;
        let points;
        const rd = Array.isArray(s.readings) && s.readings.length >= 3 ? s.readings : null;
        if (rd) {
          // The calm readings (wind gusts and bumps left out, steps lined up): the line the rate comes from.
          const cr = r.calm ? K.calmReadings(rd, r.calm) : rd;
          const step = Math.max(1, Math.floor(cr.length / 80));
          points = cr.filter((_, i) => i % step === 0 || i === cr.length - 1).map((p) => [p[0] - rd[0][0], p[1] - cr[0][1]]);
        } else {
          points = [[0, 0], [r.durationMin * 60, -r.dropIn]]; // typed in: a straight line over the scan
        }
        blocks.push({ index: x.index, title, inches: r.totalIn, leak: r.isLeak, points, seconds: r.durationMin * 60 });
      });
    });
    return blocks.sort((p, q) => p.index - q.index);
  }

  LV.story = { pumpLabel, bodyName, signedIn, scanBlocks, scanTitle, copyLines, settingLabel, scanName, baselineRows, stepRows, stepText, headline, pattern, amount, plain };
})();
