// Compare ways of turning a field scan into inches a day, to find what the ALD app does.
// usage: node tools/ald-methods.js <log> <fromISO> <toISO> <ALD inches a day>
const fs = require('fs');
const C = require(__dirname + '/../js/calc.js');
const D = require(__dirname + '/../js/decode.js');
const [file, from, to, ald] = process.argv.slice(2);
const fr = [];
for (const l of fs.readFileSync(file, 'utf8').split('\n')) {
  if (!/ NOTIFY  C\d+ /.test(l)) continue;
  const ts = l.slice(0, 24);
  if (ts < from || ts > to) continue;
  const r = D.leakvue(D.hexToBytes(l.split('|')[0].replace(/^.*?#\d+ (\+\d+ms )?/, '')));
  if (r && r.counter != null && !r.error) fr.push([Date.parse(ts) / 1000, r.px * D.LEAKVUE_IN_PER_PX]);
}
const t0 = fr[0][0], v0 = fr[0][1];
const rd = fr.map(([t, v]) => [t - t0, v - v0]);
// counter-based time: 4.77 Hz exact spacing (phone timestamps jitter)
const span = rd[rd.length - 1][0];
const pd = (s) => (-s * 86400).toFixed(3);
const out = [];
out.push(['LS every reading', pd(C.fitLine(rd).slope)]);
out.push(['LS by sample index (n/rate)', pd(C.fitLine(rd.map((p, i) => [i * span / (rd.length - 1), p[1]])).slope)]);
for (const tau of [5, 10, 15, 20, 25, 30, 45, 60]) {
  let e = rd[0][1]; const sm = rd.map((p, i) => { if (i) { const dt = p[0] - rd[i - 1][0]; const a = 1 - Math.exp(-dt / tau); e += a * (p[1] - e); } return [p[0], e]; });
  out.push(['LS after EMA tau ' + tau + 's', pd(C.fitLine(sm).slope)]);
}
const mean = (a) => a.reduce((s, p) => s + p[1], 0) / a.length;
for (const w of [10, 30, 60]) {
  const a = rd.filter((p) => p[0] <= w), b = rd.filter((p) => p[0] >= span - w);
  out.push(['endpoints, ' + w + 's means', pd((mean(b) - mean(a)) / (span - w))]);
}
const h = rd.filter((p) => p[0] < span / 2), g = rd.filter((p) => p[0] >= span / 2);
out.push(['half means', pd((mean(g) - mean(h)) / (span / 2))]);
for (const T of [span, 824, 900]) out.push(['(last-first)/' + Math.round(T) + 's', pd((rd[rd.length - 1][1] - rd[0][1]) / T)]);
// endpoint after dropping readings that jump more than X from the last kept one (the ALD app ignores wild readings)
for (const X of [0.0003, 0.0005, 0.002]) {
  let last = rd[0][1];
  for (const p of rd) if (Math.abs(p[1] - last) <= X) last = p[1];
  out.push(['endpoint, jumps >' + X * 1000 + ' mil dropped', pd((last - rd[0][1]) / span)]);
}
out.push(['calm parts (what our app shows)', pd(-C.scanRate({ readings: rd }).inPerDay / 86400)]);
console.log('readings', rd.length, 'span', span.toFixed(1), 's; ALD', ald);
for (const [k, v] of out) console.log(k.padEnd(30), v, (Math.abs(v - ald) < 0.02 ? '  <-- matches' : ''));
