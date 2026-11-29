/* Leakvue — Graphs: what goes into the ServiceTitan report (owner, 29 Nov 2026: "this is not going to be a
   report replacement"; ServiceTitan is the report). Two things to take away:
   1. Text to copy and paste, one line per scan, always in inches a day:
        Pool only on: -0.97" Leaking!
        Spa only off: -0.19" Within normal evaporation range
   2. One graph card per scan (title, the water level line, the amount in red LEAKING or green NORMAL),
      short and wide so a screenshot stays readable when ServiceTitan shrinks it. "Save all to Photos"
      makes a picture of every card at once. */
(function () {
  'use strict';
  const LV = window.LV;
  const { html, raw, fmtDate, $, $$, toast, plural } = LV.util;
  const S = LV.story;

  LV.views.report = async function (root, id) {
    const [t, s] = await Promise.all([LV.db.getTest(id), LV.db.getSettings()]);
    if (!t) {
      root.innerHTML = html`<div class="empty"><h2>Test not found</h2><a class="btn" href="#/tests">Back to tests</a></div>`;
      return {};
    }
    const prevTitle = document.title;
    document.title = [t.number, 'Leak test graphs'].filter(Boolean).join(' – ');

    const lines = S.copyLines(t, s);
    const text = lines.join('\n');
    const blocks = S.scanBlocks(t, s);

    /* One card per scan. Every graph uses the same scale, so a steeper line really is a faster drop. */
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
        <text x="${W - R}" y="${H - 6}" font-size="11" fill="#5a6878" text-anchor="end" font-family="-apple-system, system-ui, sans-serif">${mins} min test</text>
      </svg>`);
    }
    const foot = html`<footer class="rc-foot"><span>${s.companyName || ''}</span><span>${fmtDate(t.date)}</span></footer>`;
    const cards = blocks.map((b) => html`
      <section class="rcard rc-scan">
        <h2 class="rc-scan-title">${b.title}</h2>
        ${scanSvg(b)}
        <div class="rc-scan-amount ${b.leak ? 'is-leak' : 'is-ok'}">
          <strong>${S.signedIn(b.inches)}</strong> inches a day
          <span class="rc-scan-tag">${b.leak ? 'Leaking' : 'Normal'}</span>
        </div>
        ${foot}
      </section>`);

    root.innerHTML = html`
      <div class="report-toolbar">
        <a class="btn" href="#/test/${t.id}">
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>
          Back
        </a>
        <span class="muted">${t.number || ''}</span>
      </div>
      ${t.sample ? html`<p class="sample-banner">Sample test with simulated readings.</p>` : ''}

      ${lines.length ? html`
        <section class="card st-copy">
          <h2>For the ServiceTitan report</h2>
          <textarea readonly rows="${Math.max(2, lines.length)}" data-role="copy-text" aria-label="Text to paste into ServiceTitan">${text}</textarea>
          <button type="button" class="btn btn-primary" data-act="copy">Copy text</button>
        </section>` : html`<div class="empty"><h2>No scans yet</h2><p class="muted">Run a scan on the test screen, then come back here.</p></div>`}

      ${cards.length ? html`
        <div class="graphs-head">
          <h2>Graphs</h2>
          <button type="button" class="btn btn-primary" data-act="pictures">Save all to Photos</button>
        </div>
        <p class="muted small graphs-tip">Each card is sized for one screenshot. “Save all to Photos” makes a picture of every card (then choose <em>Save Images</em>).</p>
        <div class="report-cards">${cards}</div>` : ''}
    `;

    // Grow the text box to fit every line (long lines wrap on a phone).
    const ta = $('[data-role="copy-text"]', root);
    if (ta) { ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 2 + 'px'; }

    root.addEventListener('click', (e) => {
      if (e.target.closest('[data-act="copy"]')) copyText();
      const btn = e.target.closest('[data-act="pictures"]');
      if (btn && !btn.disabled) savePictures(btn);
    });

    async function copyText() {
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) await navigator.clipboard.writeText(text);
        else throw new Error('no clipboard');
        toast('Copied. Paste it into the ServiceTitan report.');
      } catch (_) {
        // Older browsers: select the text and copy it the old way.
        const ta = $('[data-role="copy-text"]', root);
        ta.focus();
        ta.select();
        ta.setSelectionRange(0, ta.value.length);
        const ok = document.execCommand && document.execCommand('copy');
        toast(ok ? 'Copied. Paste it into the ServiceTitan report.' : 'Text selected: tap Copy in the menu.');
      }
    }

    async function savePictures(btn) {
      const label = btn.textContent;
      btn.disabled = true;
      try {
        const base = (t.number || 'leak-test').replace(/[^\w-]+/g, '-');
        const images = await LV.reportImages.render($$('.rcard', root), base, (i, n) => {
          btn.textContent = 'Making picture ' + i + ' of ' + n + '…';
        });
        btn.textContent = label;
        const title = 'Leak test ' + (t.number || '');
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
