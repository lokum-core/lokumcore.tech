/* readouts.js — kamuya açık veri dosyalarından iki şeyi besler:
 *  1) hero'daki mastad grafiği (#ledger-viz): tepe VRAM / kart limiti + ölçülmüş hız.
 *  2) "Bugünkü kanıt altyapısı" okuma rayı ([data-metric]) — HTML'deki sabit
 *     değerler data ile BİREBİR aynı olacak şekilde tutulur (no-JS dürüstlüğü);
 *     bu betik değerleri data/*.json'dan yeniden hesaplayıp yazar.
 * Üçüncü taraf istek yok; yalnız same-origin data/*.json. */
(function () {
  'use strict';

  /* Koşu başına held-out görev sayısı data/statistics.json'da yayınlanıyor
   * (meta.heldout_per_run). Sabit yalnız veri dosyası okunamazsa devreye
   * girer; ham kayıtlardaki (*_heldout.jsonl, 8 koşu × 120 satır) gerçek
   * değerdir ve tests/site.test.js hem veri değerini hem DOM'u doğrular. */
  var HELDOUT_FALLBACK = 120;

  var reduced = false;
  try { reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) {}

  function j(url) {
    return fetch(url).then(function (r) { return r.ok ? r.json() : Promise.reject(url); });
  }
  function t(key, fallback) {
    var i = window.__lokumI18n;
    if (i && i.t) { var v = i.t(key); if (v && v !== key) return v; }
    return fallback;
  }

  function computeTiles(measured, stats, models, gpus) {
    var maxTasks = 0;
    stats.runs.forEach(function (r) { maxTasks = Math.max(maxTasks, r.mc_n + r.if_n); });
    return {
      deviceRuns: measured.length,
      evalRuns: stats.runs.length,
      tasksPerRun: maxTasks,
      heldout: (stats.meta && stats.meta.heldout_per_run) || HELDOUT_FALLBACK,
      pairs: stats.pairs.length,
      models: models.length,
      gpus: gpus.length
    };
  }

  function paintTiles(vals) {
    document.querySelectorAll('[data-metric]').forEach(function (el) {
      var v = vals[el.getAttribute('data-metric')];
      if (v != null) el.textContent = String(v);
    });
  }

  var NS = 'http://www.w3.org/2000/svg';
  function mk(name, attrs, text) {
    var el = document.createElementNS(NS, name);
    for (var k in attrs) el.setAttribute(k, attrs[k]);
    if (text != null) el.textContent = text;
    return el;
  }

  function renderLedger(measured, animate) {
    var mount = document.getElementById('ledger-viz');
    var fig = document.getElementById('ledger');
    if (!mount || !fig || !measured.length) return;

    var groups = [];
    measured.forEach(function (r) {
      var id = r.device_id;
      var g = groups.filter(function (x) { return x.id === id; })[0];
      if (!g) { g = { id: id, vram: r.device.vramGb, runs: [] }; groups.push(g); }
      g.runs.push(r);
    });

    var W = 460, X0 = 168, TW = 208, ROW = 25, HDR = 18, GAP = 12, PADT = 6, AXIS = 16;
    var H = PADT + groups.length * (HDR + 5 * ROW + AXIS + GAP);
    var svg = mk('svg', {
      viewBox: '0 0 ' + W + ' ' + H,
      role: 'img',
      'aria-label': t('ledger.aria', 'Measured peak VRAM and token speed')
    });

    var limitWord = t('ledger.limit', 'limit');
    var y = PADT;
    groups.forEach(function (g) {
      var limitMib = g.vram * 1024;
      var cardName = g.id.replace(/_/g, ' ');
      svg.appendChild(mk('text', { class: 'led-h', x: 0, y: y + 9 },
        cardName + ' · ' + g.vram + ' GB'));
      svg.appendChild(mk('text', { class: 'led-x', x: W, y: y + 9, 'text-anchor': 'end' },
        limitWord + ' ' + limitMib + ' MiB'));
      y += HDR;
      var gy0 = y;

      g.runs.forEach(function (r, i) {
        var ry = y + i * ROW;
        var parts = r.run_id.split('_');
        var label = parts.slice(2).join(' ');
        svg.appendChild(mk('text', { class: 'led-k', x: 0, y: ry + 9 },
          label + ' · ' + Math.round(r.measured.peak_mib) + ' MiB'));
        svg.appendChild(mk('rect', { class: 'led-bg', x: X0, y: ry + 2, width: TW, height: 8, rx: 2 }));
        var frac = Math.min(1, r.measured.peak_mib / limitMib);
        var bar = mk('rect', { class: 'led-bar', x: X0, y: ry + 2, width: TW * frac, height: 8, rx: 2 });
        if (!reduced && animate) bar.style.transitionDelay = (i * 70) + 'ms';
        svg.appendChild(bar);
        svg.appendChild(mk('text', { class: 'led-v', x: W, y: ry + 9, 'text-anchor': 'end' },
          r.measured.gen_ts.toFixed(1) + ' tok/s'));
      });
      y += 5 * ROW;
      [0.25, 0.5, 0.75].forEach(function (q) {
        svg.appendChild(mk('line', { class: 'led-grid', x1: X0 + TW * q, y1: gy0, x2: X0 + TW * q, y2: y + 2 }));
      });
      svg.appendChild(mk('line', { class: 'led-grid', x1: X0, y1: gy0, x2: X0, y2: y + 2 }));
      svg.appendChild(mk('line', { class: 'led-limit', x1: X0 + TW, y1: y - 5 * ROW, x2: X0 + TW, y2: y + 2 }));
      y += AXIS + GAP;
    });

    mount.innerHTML = '';
    mount.appendChild(svg);
    fig.classList.add('has-chart');
    if (reduced || !animate) { mount.setAttribute('data-lights', 'on'); }
    else {
      requestAnimationFrame(function () {
        requestAnimationFrame(function () { mount.setAttribute('data-lights', 'on'); });
      });
    }
  }

  function boot() {
    var i18nApi = window.LokumI18n;
    var i18nReady = (i18nApi && i18nApi.ready) ? i18nApi.ready.catch(function () {}) : Promise.resolve();
    var ready = Promise.all([
      j('data/measured_runs.json'),
      j('data/statistics.json'),
      j('data/model_catalog.json'),
      j('data/gpu_catalog.json'),
      i18nReady
    ]).then(function (d) {
      var vals = computeTiles(d[0], d[1], d[2].models, d[3].entries);
      paintTiles(vals);
      cache = d[0];
      renderLedger(cache, true);
      api.values = vals;
      if (window.LokumI18n && window.LokumI18n.onChange) {
        window.LokumI18n.onChange(function () { if (cache.length) renderLedger(cache, false); });
      }
    }).catch(function () { /* sessiz: HTML varsayılanları zaten data ile aynı */ });
    return ready;
  }

  var cache = [];

  var api = { ready: null, values: null, rerender: renderLedger };
  window.LokumReadouts = api;
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { api.ready = boot(); });
  } else {
    api.ready = boot();
  }
})();
