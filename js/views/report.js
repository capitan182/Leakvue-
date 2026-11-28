/* Leakvue — homeowner report. Three plain cards (is it leaking and how much, where, what next), each
   sized for a phone screen so it can be screenshotted on its own. The technical pages (bars, graphs,
   numbers) are added only when the tech switches them on. */
(function () {
  'use strict';
  const LV = window.LV;
  const { html, raw, fmtDate, $$, toast, plural } = LV.util;
  const K = LV.calc;
  const S = LV.story;
  const C = LV.catalog;

  const ICONS = {
    ok: '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M3 8.5l3 3 7-7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    warn: '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M8 2l6.5 12h-13z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M8 6.5v3.5M8 12v.01" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
    info: '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M8 7.5v4M8 5v.01" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
  };

  LV.views.report = async function (root, id) {
    const [t, s] = await Promise.all([LV.db.getTest(id), LV.db.getSettings()]);
    if (!t) {
      root.innerHTML = html`<div class="empty"><h2>Test not found</h2><a class="btn" href="#/tests">Back to tests</a></div>`;
      return {};
    }
    // Each body of water (pool, separately tested spa…) is analyzed on its own scans. With one
    // body the report is exactly the three plain cards; with several, card 1 lists each result.
    const all = K.analyzeAll(t, s);
    const shown = all.filter((x) => x.a.done.length);
    const isMulti = shown.length > 1;
    const main = shown[0] || all[0];
    const a = main.a;
    const pool = main.body;
    const cond = t.conditions || {};
    const dateText = fmtDate(t.date, { year: 'numeric', month: 'long', day: 'numeric' });
    const contact = [s.phone, s.website].filter(Boolean).join(' · ');

    const prevTitle = document.title;
    document.title = [t.number, 'Pool Leak Test'].filter(Boolean).join(' – ');

    const brand = html`
      <div class="rc-brand">
        ${s.logo ? html`<img src="${s.logo}" alt="">` : ''}
        <div>
          <div class="rc-co">${s.companyName || 'Leak Detection'}</div>
          ${s.companyTagline ? html`<div class="rc-tag">${s.companyTagline}</div>` : ''}
        </div>
      </div>`;
    const foot = html`
      <footer class="rc-foot">
        <span>${s.companyName || ''}${contact ? ' · ' + contact : ''}</span>
        <span>${fmtDate(t.date)}</span>
      </footer>`;
    const card = (cls, body) => html`<section class="rcard ${cls}">${body}${foot}</section>`;

    /* ---------- The homeowner report: three plain cards ---------- */
    const p = S.plain(a, s, pool.body);
    const plains = shown.map((x) => ({ x, p: S.plain(x.a, s, x.body.body), name: S.bodyName(t, x.body.id) }));

    /* 1 (several bodies). One row per body of water. */
    const answerMulti = isMulti ? card('rc-answer', html`
      ${brand}
      <h2 class="rc-title">Your leak test</h2>
      <p class="rc-sub">${dateText}</p>
      <div class="body-rows">
        ${plains.map(({ p: q, name }) => html`
          <div class="body-row">
            <div class="body-row-name">${name}</div>
            ${q.kind === 'leak' ? html`<div class="verdict verdict-leak">Leaking</div>
              <div class="body-row-num"><strong>${q.big}</strong> inches a day</div>` : ''}
            ${q.kind === 'normal' ? html`<div class="verdict verdict-ok">${raw(ICONS.ok)} Not leaking</div>
              ${q.big ? html`<div class="body-row-num"><strong>${q.big}</strong> inches a day, within normal evaporation rate</div>` : ''}` : ''}
            ${q.kind === 'retest' ? html`<div class="verdict verdict-warn">${raw(ICONS.warn)} Test again</div>
              <div class="body-row-num">Water was being added during the test</div>` : ''}
          </div>`)}
      </div>
      <ul class="rc-lines"><li>Normal evaporation is only about ${K.fmtIn(a.evap)} inches a day. Losing more than that means a leak.</li></ul>
    `) : '';

    /* 1. Is it leaking, and how much? */
    const answer = isMulti ? answerMulti : card('rc-answer', html`
      ${brand}
      <h2 class="rc-title">Your ${p.thing} leak test</h2>
      <p class="rc-sub">${dateText}</p>
      ${p.kind === 'pending' ? html`<p class="rc-sentence">The results will show here once the test is done.</p>` : ''}
      ${p.kind === 'retest' ? html`
        <div class="verdict verdict-warn">${raw(ICONS.warn)} ${p.verdict}</div>
        <ul class="rc-lines">${p.lines.map((l) => html`<li>${l}</li>`)}</ul>` : ''}
      ${p.kind === 'normal' ? html`
        <div class="verdict verdict-ok">${raw(ICONS.ok)} ${p.verdict}</div>
        ${p.big ? html`<div class="hero hero-ok">
          <div class="hero-pre">${p.pre}</div>
          <div class="hero-num">${p.big}</div>
          <div class="hero-unit">${p.unit}</div>
        </div>` : ''}
        <ul class="rc-lines">${p.lines.map((l) => html`<li>${l}</li>`)}</ul>` : ''}
      ${p.kind === 'leak' ? html`
        <div class="verdict verdict-leak">Yes, your ${p.thing} is leaking</div>
        <div class="hero">
          <div class="hero-pre">${p.qual}</div>
          <div class="hero-num">${p.big}</div>
          <div class="hero-unit">${p.unit}</div>
        </div>
        <ul class="rc-lines">${p.lines.map((l) => html`<li>${l}</li>`)}</ul>` : ''}
    `);

    /* 1b. One card per test (owner's layout): a title like "Pool on", a line graph of the water level
       during that test, and the amount below in red (leaking) or green (normal). Short and wide, so
       it stays readable when ServiceTitan shrinks a screenshot. Every graph uses the same scale, so a
       steeper line really is a faster drop. */
    const blocks = S.scanBlocks(t, s);
    const maxSec = Math.max(60, ...blocks.map((b) => b.seconds));
    const maxDrop = Math.max(0.0005, ...blocks.map((b) => Math.max(...b.points.map((q) => -q[1]))));
    function scanSvg(b) {
      const W = 320, H = 132, L = 6, R = 14, T = 26, B = 22;
      const x = (sec) => L + (sec / maxSec) * (W - L - R);
      const y = (d) => T + (-d / maxDrop) * (H - T - B);
      const color = b.leak ? '#b3261e' : '#18794e';
      const pts = b.points.map((q) => x(q[0]).toFixed(1) + ',' + y(q[1]).toFixed(1)).join(' ');
      const last = b.points[b.points.length - 1];
      const mins = Math.round(b.seconds / 60);
      return raw(`<svg class="rc-scan-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Water level during the test">
        <rect x="0" y="0" width="${W}" height="${H}" rx="10" fill="#f5f7fa"/>
        <line x1="${L}" x2="${W - R}" y1="${y(0)}" y2="${y(0)}" stroke="#8893a0" stroke-width="1.5" stroke-dasharray="5 5"/>
        <text x="${L + 4}" y="${y(0) - 7}" font-size="11" fill="#5a6878" font-family="-apple-system, system-ui, sans-serif">Water level at the start</text>
        <polyline points="${pts}" fill="none" stroke="${color}" stroke-width="3.5" stroke-linejoin="round" stroke-linecap="round"/>
        <circle cx="${x(last[0])}" cy="${y(last[1])}" r="5" fill="${color}"/>
        <text x="${W - R}" y="${H - 6}" font-size="11" fill="#5a6878" text-anchor="end" font-family="-apple-system, system-ui, sans-serif">${mins} min</text>
      </svg>`);
    }
    const scanCards = blocks.map((b) => card('rc-scan', html`
      <h2 class="rc-scan-title">${b.title}</h2>
      ${scanSvg(b)}
      <div class="rc-scan-amount ${b.leak ? 'is-leak' : 'is-ok'}">
        <strong>${S.signedIn(b.inches)}</strong> inches a day
        <span class="rc-scan-tag">${b.leak ? 'Leaking' : 'Normal'}</span>
      </div>
    `));

    /* 2. Where is it? (one card per leaking body of water) */
    const whereCard = (w, name) => card('rc-where', html`
      ${name ? html`<div class="rc-body-tag">${name}</div>` : ''}
      <h2 class="rc-title">${w.title}</h2>
      ${w.spot ? html`<p class="rc-spot">${w.spot}</p>` : ''}
      ${w.detail ? html`<p class="rc-plain">${w.detail}</p>` : ''}
      ${w.why ? html`<p class="rc-why"><span>How we know</span>${w.why}</p>` : ''}
    `);
    const where = isMulti
      ? plains.filter((y) => y.p.where).map((y) => whereCard(y.p.where, y.name))
      : (p.where ? whereCard(p.where, '') : '');

    /* 3. What happens next (with the fine print) */
    const nextPlain = card('rc-next', html`
      ${brand}
      <h2 class="rc-title">What happens next</h2>
      <p class="rc-message">${t.message || C.plain.nextDefault}</p>
      <div class="rc-contact">
        ${t.technician ? html`<div><span class="muted">Your technician</span><strong>${t.technician}</strong></div>` : ''}
        ${s.phone ? html`<div><span class="muted">Questions? Call</span><strong>${s.phone}</strong></div>` : ''}
      </div>
      ${s.disclaimer ? html`<p class="fine">${s.disclaimer}</p>` : ''}
      <p class="fine">Report ${t.number}</p>
    `);

    /* ---------- Technical pages (off unless the tech switches them on), per body of water ---------- */
    function techPages(a, pool, label) {
    const pat = S.pattern(a);
    const withReadings = a.done.filter((x) => x.result.source === 'readings');
    const tag = label ? html`<div class="rc-body-tag">${label}</div>` : '';

    /* 2. Pump on vs off */
    const rows = S.baselineRows(a);
    const evapCaption = a.evapGal != null
      ? 'Normal evaporation today: about ' + K.fmtGal(a.evapGal) + ' gallons a day (' + K.fmtIn(a.evap) + '″).'
      : 'Normal evaporation today: about ' + K.fmtIn(a.evap) + '″ a day.';
    const compare = rows.length ? card('rc-compare', html`${tag}
      <h2 class="rc-title">${rows.length > 1 ? 'Each setting we tested' : 'What we measured'}</h2>
      <p class="rc-sub">How fast the pool lost water in each ${rows.length > 1 ? 'test' : 'scan'}${a.gpi != null ? ', in gallons per day' : ', in inches per day'}.</p>
      ${LV.charts.lossBars(rows, { caption: evapCaption })}
      ${pat ? html`<div class="callout"><div class="callout-k">What this means</div><strong>${pat.title}</strong><p>${pat.body}</p></div>` : ''}
    `) : '';

    /* 3. Isolation rescans */
    const steps = a.steps.length ? card('rc-steps', html`${tag}
      <h2 class="rc-title">Narrowing it down</h2>
      <p class="rc-sub">We closed off part of the system and scanned again to see whether the leak stopped.</p>
      ${a.steps.map((st, i) => {
        const txt = S.stepText(st);
        return html`<div class="step">
          <div class="step-head"><span class="step-num">${i + 1}</span> Isolated: <strong>${st.scan.isolated || 'a line'}</strong></div>
          ${LV.charts.lossBars(S.stepRows(st), { legend: i === 0 })}
          <div class="badge badge-${txt.tone}">${raw(ICONS[txt.tone])} ${txt.badge}</div>
          <p class="small">${txt.text}</p>
        </div>`;
      })}
    `) : '';

    /* 4. Water level graphs (only for scans with LeakVue readings) */
    let yMin = 0, yMax = 0;
    withReadings.forEach((x) => {
      const ext = LV.charts.levelExtent(x.scan.readings, x.result.fit);
      yMin = Math.min(yMin, ext[0]);
      yMax = Math.max(yMax, ext[1]);
    });
    const graphs = withReadings.length ? card('rc-graphs', html`${tag}
      <h2 class="rc-title">Water level during each scan</h2>
      <p class="rc-sub">The steeper the line slopes down, the faster the pool is losing water. All graphs use the same scale.</p>
      ${LV.charts.LEVEL_LEGEND}
      ${withReadings.map((x) => html`
        <div class="graph">
          <div class="graph-head"><strong>${S.scanName(x)}</strong> <span class="muted">· ${K.fmtIn(x.result.totalIn)}″ a day</span></div>
          ${LV.charts.levelChart(x.scan.readings, x.result.fit, { yMin, yMax, height: withReadings.length > 2 ? 132 : 160, legend: false, title: S.scanName(x), calm: x.result.calm })}
        </div>`)}
    `) : '';

    /* 6. Details: the numbers behind every chart */
    const details = card('rc-details', html`${tag}
      <h2 class="rc-title">Test details</h2>
      ${a.done.length ? html`<table class="rc-table">
        <thead><tr><th>Scan</th><th>Time</th><th>Drop</th><th>Loss a day</th></tr></thead>
        <tbody>${a.done.map((x) => html`<tr>
          <td>${S.scanName(x)}</td>
          <td>${LV.charts.mmss(x.result.durationMin * 60)}</td>
          <td>${K.fmtIn(x.result.dropIn, 4)}″</td>
          <td>${x.result.rising ? html`Rose<br><span class="muted">water added, not used</span>`
            : html`${K.fmtIn(x.result.totalIn)}″${x.result.totalGal != null ? html`<br><span class="muted">${K.fmtGal(x.result.totalGal)} gal</span>` : ''}`}</td>
        </tr>`)}</tbody>
      </table>` : ''}
      <dl class="rc-dl">
        <div><dt>Tested</dt><dd>${pool.body || 'Pool'}${a.area != null ? ' · ' + Math.round(a.area).toLocaleString() + ' sq ft surface' : ''}</dd></div>
        ${a.gpi != null ? html`<div><dt>1 inch of water</dt><dd>${K.fmtGal(a.gpi)} gallons</dd></div>` : ''}
        <div><dt>Normal evaporation used</dt><dd>${K.fmtIn(a.evap)}″ a day</dd></div>
        ${cond.weather ? html`<div><dt>Weather</dt><dd>${cond.weather}</dd></div>` : ''}
        <div><dt>Auto-fill</dt><dd>${cond.autofillOff ? 'Off during test' : 'Not confirmed off'}</dd></div>
        <div><dt>Report #</dt><dd>${t.number}</dd></div>
      </dl>
    `);
    return html`${compare}${steps}${graphs}${details}`;
    }
    const technical = (isMulti ? shown : [main]).map((x) => techPages(x.a, x.body, isMulti ? S.bodyName(t, x.body.id) : ''));

    root.innerHTML = html`
      <div class="report-toolbar no-print">
        <a class="btn" href="#/test/${t.id}">
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>
          Edit
        </a>
        <div class="report-actions">
          <button type="button" class="btn" data-act="print">Print / PDF</button>
          <button type="button" class="btn" data-act="pictures">Save to Photos</button>
        </div>
      </div>
      <div class="st-box no-print">
        <div>
          <strong>For your ServiceTitan report</strong>
          <p class="muted small">One wide picture with big text, so it stays readable when ServiceTitan shrinks it in the PDF.</p>
        </div>
        <button type="button" class="btn btn-primary" data-act="st-picture">Save ServiceTitan picture</button>
      </div>
      <p class="report-tip no-print">To text the homeowner, screenshot any card below, or tap <strong>Save to Photos</strong> for all of them
      (then choose <em>Save Images</em>).</p>
      ${t.sample ? html`<p class="sample-banner no-print">Sample report with simulated readings.</p>` : ''}
      <label class="check report-detail no-print">
        <input type="checkbox" data-act="detail" ${t.reportDetail ? 'checked' : ''}>
        Add the technical pages (graphs and numbers) for someone who wants them
      </label>
      <div class="report-cards">
        ${answer}${scanCards}${where}${nextPlain}
        <div class="rc-technical" data-role="technical" ${t.reportDetail ? '' : 'hidden'}>${technical}</div>
      </div>
    `;
    LV.charts.enhance(root);

    root.addEventListener('click', (e) => {
      if (e.target.closest('[data-act="print"]')) window.print();
      const btn = e.target.closest('[data-act="pictures"]');
      if (btn && !btn.disabled) savePictures(btn);
      const st = e.target.closest('[data-act="st-picture"]');
      if (st && !st.disabled) saveSummary(st);
    });

    async function saveSummary(btn) {
      btn.disabled = true;
      try {
        // With several bodies of water, the picture leads with the one that matters most (a leak first).
        const top = isMulti ? K.headlineBody(shown) : main;
        const pTop = isMulti ? S.plain(top.a, s, top.body.body) : p;
        const img = LV.reportImages.summaryPicture(pTop, {
          company: s.companyName, date: fmtDate(t.date), number: t.number,
          bodyName: isMulti ? S.bodyName(t, top.body.id) : '',
        }, baseName());
        const title = 'Leak test summary ' + (t.number || '');
        if (LV.native.isNative()) {
          if (await LV.native.shareImages([img], title)) toast('Picture ready');
        } else {
          await LV.reportImages.shareOnWeb([img], title);
        }
      } catch (err) {
        console.error(err);
        toast('Could not make the picture: ' + (err && err.message ? err.message : err), 'error');
      } finally {
        btn.disabled = false;
      }
    }
    function baseName() {
      return (t.number || 'leak-test').replace(/[^\w-]+/g, '-');
    }
    root.addEventListener('change', (e) => {
      if (e.target.dataset.act !== 'detail') return;
      t.reportDetail = e.target.checked;
      $$('[data-role="technical"]', root).forEach((el) => { el.hidden = !t.reportDetail; });
      LV.db.saveTest(t).catch(() => {});
    });

    async function savePictures(btn) {
      const label = btn.textContent;
      btn.disabled = true;
      try {
        const base = (t.number || 'leak-test').replace(/[^\w-]+/g, '-');
        const images = await LV.reportImages.render($$('.rcard', root).filter((el) => el.offsetParent !== null), base, (i, n) => {
          btn.textContent = 'Making picture ' + i + ' of ' + n + '…';
        });
        btn.textContent = label;
        const title = 'Pool leak test ' + (t.number || '');
        if (LV.native.isNative()) {
          if (await LV.native.shareImages(images, title)) toast(plural(images.length, 'picture') + ' ready');
        } else {
          await LV.reportImages.shareOnWeb(images, title);
        }
      } catch (err) {
        console.error(err);
        toast('Could not make the pictures: ' + (err && err.message ? err.message : err), 'error');
      } finally {
        btn.disabled = false;
        btn.textContent = label;
      }
    }

    return { destroy() { document.title = prevTitle; } };
  };
})();
