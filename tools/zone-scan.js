// Per-zone level change from a Lab log with "Zone N" / "Changed to zone N" notes (floor cleaning systems).
// usage: node tools/zone-scan.js <log> [noteLagSec]   (V=1 prints every zone run)
const fs = require('fs'), K = require(__dirname + '/../js/calc.js'), D = require(__dirname + '/../js/decode.js');
const [file, lagArg] = process.argv.slice(2); const lag = +(lagArg || 0);
const fr = [], notes = [];
for (const l of fs.readFileSync(file, 'utf8').split('\n')) {
  const t = Date.parse(l.slice(0, 24)) / 1000;
  if (/ NOTE    /.test(l)) { notes.push([t, l.replace(/^.*? NOTE +/, '').split('  [')[0].trim()]); continue; }
  if (!/ NOTIFY  C\d+ /.test(l)) continue;
  const r = D.leakvue(D.hexToBytes(l.split('|')[0].replace(/^.*?#\d+ (\+\d+ms )?/, '')));
  if (r && !r.error && r.counter != null) fr.push([t, r.px * D.LEAKVUE_IN_PER_PX]);
}
const start = notes.find((n) => /ALD scan started/.test(n[1]) && n[0] > fr[0][0] + 600)[0];
const end = notes.filter((n) => /ALD scan finished/.test(n[1])).pop()[0];
const scan = fr.filter((p) => p[0] >= start - 3 && p[0] <= end);
const t0 = scan[0][0], v0 = scan[0][1];
const rd = scan.map((p) => [p[0] - t0, (p[1] - v0)]);
const full = K.scanRate({ readings: rd });
console.log('scan', ((end - start) / 60).toFixed(1), 'min, frames', rd.length, '| whole scan', (-full.inPerDay).toFixed(2), '±', full.plusMinus.toFixed(2), 'in/day | endpoint', (rd[rd.length - 1][1] / rd[rd.length - 1][0] * 86400).toFixed(2));
// zone segments
let zn = notes.filter((n) => n[0] >= start - 1 && n[0] <= end && /zone/i.test(n[1]));
let prev = null; const segs = [];
zn.forEach((n, i) => {
  let m = n[1].match(/zone\s*(\d)/i); let z = m ? +m[1] : (prev % 6) + 1; prev = z;
  const a = n[0] - t0 + lag, b = (i + 1 < zn.length ? zn[i + 1][0] : end) - t0 + lag;
  segs.push({ z, a, b });
});
const med = (a, b) => { const w = rd.filter((p) => p[0] >= a && p[0] < b).map((p) => p[1]).sort((x, y) => x - y); return w.length ? w[w.length >> 1] : null; };
const byZ = {};
for (const s of segs) {
  const pts = rd.filter((p) => p[0] >= s.a && p[0] < s.b);
  if (pts.length < 20) continue;
  const slope = -K.fitLine(pts).slope * 86400;
  const net = (med(s.b - 4, s.b) - med(s.a, s.a + 4)) * 1000; // mil
  const meanLvl = pts.reduce((x, p) => x + p[1], 0) / pts.length * 1000;
  (byZ[s.z] = byZ[s.z] || []).push({ slope, net, meanLvl, dur: s.b - s.a, a: s.a });
  if (process.env.V) console.log('zone', s.z, 'at', s.a.toFixed(0) + 's', 'for', (s.b - s.a).toFixed(0) + 's', 'rate', slope.toFixed(1), 'in/day', 'net', net.toFixed(2), 'mil', 'mean level', meanLvl.toFixed(2));
}
console.log('zone | runs | loss rate in/day (each run) | mean | total level change while running (mil)');
for (const z of Object.keys(byZ).sort()) {
  const r = byZ[z]; const m = r.reduce((a, x) => a + x.slope * x.dur, 0) / r.reduce((a, x) => a + x.dur, 0);
  const totNet = r.reduce((a, x) => a + x.net, 0);
  console.log(' ', z, '|', r.length, '|', r.map((x) => x.slope.toFixed(1)).join(', '), '|', m.toFixed(2), '|', totNet.toFixed(2), '(' + r.map((x) => x.net.toFixed(2)).join(', ') + ')');
}
