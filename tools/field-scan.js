// A field scan from a Lab log: our inches a day, calm parts, steadiness, and when early stop would have called it.
// usage: node tools/field-scan.js <log> [fromISO] [toISO] [evap+margin threshold]
const fs = require('fs');
const C = require(__dirname + '/../js/calc.js');
const D = require(__dirname + '/../js/decode.js');
const [file, from, to, thr] = process.argv.slice(2);
const frames = [];
for (const l of fs.readFileSync(file, 'utf8').split('\n')) {
  if (!/ NOTIFY  C\d+ /.test(l)) continue;
  const ts = l.slice(0, 24);
  if ((from && ts < from) || (to && ts > to)) continue;
  const bytes = D.hexToBytes(l.split('|')[0].replace(/^.*?#\d+ (\+\d+ms )?/, ''));
  const r = D.leakvue(bytes);
  if (!r) continue;
  frames.push({ t: Date.parse(ts) / 1000, r });
}
const test = frames.filter((f) => f.r.counter != null);
const slow = frames.filter((f) => f.r.counter == null);
const errs = test.filter((f) => f.r.error).length;
const ok = test.filter((f) => !f.r.error);
console.log('frames:', frames.length, '| test frames (5-byte):', test.length, '| slow (sensor screen):', slow.length, '| out of zone:', errs);
if (!ok.length) process.exit(0);
// first test frame after a counter reset = the ALD app pressed Test
let startIdx = 0;
for (let i = 1; i < test.length; i++) if (test[i].r.counter === 0 && test[i - 1].r.counter !== 255) startIdx = i;
const t0 = ok[0].t;
const IN = (r) => r.px * D.LEAKVUE_IN_PER_PX;
const rd = ok.map((f) => [f.t - t0, IN(f.r) - IN(ok[0].r)]);
const span = rd[rd.length - 1][0];
console.log('test from', new Date(ok[0].t * 1000).toISOString(), 'to', new Date(ok[ok.length - 1].t * 1000).toISOString(), '=', (span / 60).toFixed(1), 'min');
let drops = 0;
for (let i = 1; i < test.length; i++) { const g = D.leakvueGap(test[i - 1].r.counter, test[i].r.counter); if (g > 1) drops += g - 1; }
console.log('dropped packets:', drops);
const all = C.scanRate({ readings: rd, useAll: true });
const calm = C.scanRate({ readings: rd });
console.log('rate, every reading :', (-all.inPerDay).toFixed(3), 'in/day (shown as', (all.inPerDay > 0 ? '-' : '+') + Math.abs(all.inPerDay).toFixed(2) + '")');
console.log('rate, calm parts    :', (-calm.inPerDay).toFixed(3), 'in/day ±', calm.plusMinus != null ? calm.plusMinus.toFixed(3) : '?', calm.calm ? '| left out ' + JSON.stringify(calm.calm.excluded.map((e) => e.map((x) => Math.round(x)))) + ' calm ' + Math.round(calm.calm.calmSec) + 's' : '| nothing left out');
const q = C.scanQuality(rd);
console.log('steadiness:', q.grade, JSON.stringify(q.issues.map((x) => x.code + ':' + x.level + (x.at != null ? '@' + Math.round(x.at) + 's' : '') + (x.value != null && x.code === 'bounce' ? '=' + x.value.toFixed(5) : ''))), 'thirds:', q.thirds && q.thirds.map((v) => v.toFixed(2)).join(' / '));
const T = thr ? Number(thr) : 0.35;
let first = null;
for (let s = 60; s <= span; s += 10) {
  const e = C.earlyStop(rd.filter((p) => p[0] <= s), { threshold: T });
  if (['leak', 'normal', 'rising'].includes(e.state)) { first = { s, e }; break; }
}
console.log('early stop (line at', T, 'in/day):', first ? first.e.state + ' at ' + Math.floor(first.s / 60) + ':' + String(first.s % 60).padStart(2, '0') + ', ' + first.e.rate.toFixed(3) + ' ± ' + first.e.plusMinus.toFixed(3) : 'not certain within the scan');
// every-minute running rate, to compare with the ALD app's projection
const row = [];
for (let m = 1; m <= Math.floor(span / 60); m++) { const f = C.fitLine(rd.filter((p) => p[0] <= m * 60)); row.push(m + 'm ' + (-f.slope * 86400).toFixed(2)); }
console.log('running rate (in/day, + = loss):', row.join(' | '));
