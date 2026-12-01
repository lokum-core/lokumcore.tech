/* Lokum Core - tarayici olcum arayuzu
 *
 * Iki katman, tek card:
 *   1. TARAYICI OLCUMU : ziyaretcinin kendi cihazinda olculen GB/s (probe calisirsa)
 *   2. OLCUM (referans): laboratuvarin olctugu kosular (her cihazda calisir, 0 bayt)
 *
 * KURAL: tarayicidan cikan sayi llama.cpp OLCUM satirlarinin yanina konmaz;
 * tarayici motoru masaustunde native llama.cpp'nin ~%24-31'i kadarini iletir.
 * Bu yuzden burada bant genisligi ve cam tavan gosterilir, tok/s iddia edilmez.
 */
(function () {
  'use strict';

  const T = (k) => (typeof window !== 'undefined' && window.LokumI18n ? window.LokumI18n.t(k) : k);
  const els = {};
  let runs = null;
  let catalog = null;
  let lastReport = null;
  let busy = false;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }
  function fill(tpl, params) {
    let out = esc(tpl);
    Object.keys(params || {}).forEach(k => { out = out.split('{' + k + '}').join(esc(String(params[k]))); });
    return out;
  }
  const num = (v, d) => (v == null || !Number.isFinite(Number(v)) ? '—' : Number(v).toFixed(d == null ? 1 : d));

  function cacheEls() {
    ['probe-card', 'probe-btn', 'probe-status', 'probe-out', 'ref-select', 'ref-out', 'gpu-select', 'gpu-custom']
      .forEach(id => { els[id] = document.getElementById(id); });
  }

  async function loadRuns() {
    if (runs) return runs;
    try {
      runs = await fetch('data/measured_runs.json', { cache: 'no-cache' }).then(r => r.json());
    } catch (e) { runs = []; }
    return runs;
  }

  async function loadCatalog() {
    if (catalog) return catalog;
    try { catalog = await fetch('data/gpu_catalog.json', { cache: 'no-cache' }).then(r => r.json()); }
    catch (e) { catalog = null; }
    return catalog;
  }

  /** Panelin secili karti (probe-ui panele yazi yazmaz, DOM'dan okur). */
  function currentDevice() {
    if (!catalog) return null;
    const sel = els['gpu-select'];
    const id = sel && sel.value;
    const gpus = catalog.gpus || catalog.devices || [];
    if (id) {
      const hit = (Array.isArray(gpus) ? gpus : []).find(g => g.id === id);
      if (hit) return { id: hit.id, label: hit.name || hit.id, bandwidthGbs: hit.bandwidth_gbs || null };
    }
    const raw = (els['gpu-custom'] && els['gpu-custom'].value) || '';
    if (raw && window.LokumSolver && window.LokumSolver.resolveGpu) {
      const res = window.LokumSolver.resolveGpu(raw, catalog);
      if (res && res.matched) {
        return { id: res.matched.id, label: raw, bandwidthGbs: res.bandwidthGbs || (res.matched.bandwidth_gbs) || null };
      }
    }
    return null;
  }

  /* browser-probe.js dil bilmeyen kodlar üretir (m-, r-, b-, n-, err- önekleri);
   * burada çevrilir. Böylece İngilizce sayfada Türkçe yöntem satırı görünmüyor. */
  const PROBE_CODES = {
    'm-compute-copy': 'probe.mCompute',
    'm-cpu-copy': 'probe.mCpuCopy',
    'm-tex-copy': 'probe.mTexCopy',
    'r-cpu': 'probe.rCpu',
    'r-unknown-gpu': 'probe.rUnknownGpu',
    'r-unknown-adapter': 'probe.rUnknownAdapter',
    'b-unknown': 'probe.bUnknown',
    'n-insecure': 'probe.nInsecure',
    'n-no-coi': 'probe.nNoCoi',
    'n-save-data': 'probe.nSaveData',
    'err-generic': 'probe.errGeneric'
  };

  function probeText(v, info) {
    if (v == null) return '';
    const key = PROBE_CODES[v];
    if (!key) return String(v);
    /* fill() HTML kaçışı da yapıyor; buradan düz metin çıkıyor, çağıran esc()liyor. */
    const tpl = T(key);
    const vars = { fmt: (info && info.fmt) || '', passes: (info && info.passes) != null ? info.passes : '' };
    return Object.keys(vars).reduce((s, k) => s.split('{' + k + '}').join(String(vars[k])), tpl);
  }

  /* "webgpu: err-generic" gibi deneme satırlarının yalnız son kısmı çevrilir. */
  function probeAttempt(a) {
    const s = String(a == null ? '' : a);
    const i = s.indexOf(': ');
    if (i < 0) return probeText(s);
    return s.slice(0, i + 2) + probeText(s.slice(i + 2));
  }

  /* ---------- olcum ---------- */

  async function onProbeClick() {
    if (busy || !window.LokumProbe) return;
    busy = true;
    els['probe-btn'].disabled = true;
    els['probe-status'].innerHTML = '<span class="tier tier--browser">' + esc(T('probe.badge')) + '</span> ' + esc(T('probe.running'));
    let report;
    try {
      report = await window.LokumProbe.run({
        onProgress: (p) => {
          els['probe-status'].innerHTML = esc(T('probe.probing')) + ' ' + esc(p.phase) + ' ' + (p.gbps ? num(p.gbps) + ' GB/s' : '…');
        }
      });
    } catch (e) {
      report = { measured: false, attempts: [String(e && e.message || e)], notes: [] };
    }
    lastReport = report;
    busy = false;
    els['probe-btn'].disabled = false;
    renderProbe();
  }

  function rooflineLine(r) {
    if (!window.LokumSolver || !window.LokumSolver.speed) return '';
    const ref = (runs || []).find(x => x && x.model && x.measured && x.measured.gen_ts);
    if (!ref) return '';
    const est = window.LokumSolver.speed(ref.model, { bandwidthGbs: r.bandwidthGbs });
    if (!est) return '';
    return '<p class="hint">' + fill(T('probe.roofline'), {
      model: ref.model_id || ref.run_id,
      lo: num(est.low, 0), hi: num(est.high, 0),
      lab: num(ref.measured.gen_ts, 1),
      labDevice: ref.device_id,
      share: num(100 * (r.bandwidthGbs / (ref.device && ref.device.bandwidthGbs || 0)), 0)
    }) + '</p>';
  }

  function renderProbe() {
    const r = lastReport;
    if (!r) return;
    if (!r.measured) {
      els['probe-status'].innerHTML = '<span class="tier tier--unknown">' + esc(T('probe.failed')) + '</span>';
      els['probe-out'].innerHTML =
        '<div class="empty">' + esc(T('probe.failedBody')) + '</div>' +
        '<p class="hint">' + esc(T('probe.attempts')) + ': ' + esc((r.attempts || []).map(probeAttempt).join(' · ')) + '</p>' +
        ((r.notes || []).length ? '<p class="hint">' + esc((r.notes || []).map(probeText).join(' · ')) + '</p>' : '');
      return;
    }

    els['probe-status'].innerHTML = '<span class="tier tier--browser">' + esc(T('probe.badge')) + '</span> ' +
      esc(T('probe.measuredAgo'));

    const dev = currentDevice();
    const spec = dev && dev.bandwidthGbs ? (typeof dev.bandwidthGbs === 'object' ? (dev.bandwidthGbs.gddr6 || dev.bandwidthGbs.ddr5 || dev.bandwidthGbs.ddr4 || null) : dev.bandwidthGbs) : null;
    const share = spec ? Math.round((r.bandwidthGbs / spec) * 100) : null;

    const rows = [];
    rows.push('<div class="probe-num"><b>' + num(r.bandwidthGbs) + '</b><span>GB/s</span></div>');
    if (share != null) {
      rows.push('<p class="hint">' + fill(T('probe.share'), { spec: num(spec, 0), device: esc(dev.label), pct: share }) + '</p>');
    }
    rows.push('<table class="probe-table"><tbody>');
    rows.push('<tr><th>' + esc(T('probe.engine')) + '</th><td>' + esc(r.engine.toUpperCase()) + ' · ' + esc(probeText(r.method, r.methodInfo)) + '</td></tr>');
    rows.push('<tr><th>' + esc(T('probe.renderer')) + '</th><td>' + esc(r.renderer ? probeText(r.renderer) : '—') + '</td></tr>');
    if (r.backend) rows.push('<tr><th>' + esc(T('probe.backend')) + '</th><td>' + esc(probeText(r.backend)) + '</td></tr>');
    if (r.copyGbps != null && r.readGbps != null) {
      rows.push('<tr><th>' + esc(T('probe.splits')) + '</th><td>' + num(r.copyGbps) + ' / ' + num(r.readGbps) + ' GB/s</td></tr>');
    }
    rows.push('<tr><th>' + esc(T('probe.buffer')) + '</th><td>' + esc(String(r.bufferMiB || '—')) + ' MiB · ' + esc(String(r.reps ? (r.reps.copy || []).length : '—')) + ' ' + esc(T('probe.reps')) + '</td></tr>');
    rows.push('<tr><th>' + esc(T('probe.time')) + '</th><td>' + esc(String(r.durationMs || '—')) + ' ms</td></tr>');
    rows.push('</tbody></table>');
    rows.push(rooflineLine(r));
    rows.push('<p class="hint probe-warn">' + esc(T('probe.notComparable')) + '</p>');
    if ((r.notes || []).length) rows.push('<p class="hint">' + esc((r.notes || []).map(probeText).join(' · ')) + '</p>');
    els['probe-out'].innerHTML = rows.join('');
  }

  /* ---------- laboratuvar referansi ---------- */

  function runLabel(r) {
    const dev = String(r.device_id || '').replace(/_/g, ' ');
    const kv = r.cfg ? (r.cfg.kvK + '/' + r.cfg.kvV) : '—';
    const ctx = r.cfg ? (r.cfg.ctx / 1024) + 'K' : '—';
    return dev + ' · ' + (r.model_id || r.run_id) + ' · ' + kv + ' · ' + ctx;
  }

  function buildRefSelect() {
    const sel = els['ref-select'];
    if (!sel) return;
    const list = (runs || []).filter(r => r && r.measured && r.measured.gen_ts);
    if (!list.length) {
      sel.innerHTML = '<option value="">' + esc(T('ref.none')) + '</option>';
      sel.disabled = true;
      return;
    }
    sel.innerHTML = list.map((r, i) => '<option value="' + i + '">' + esc(runLabel(r)) + '</option>').join('');
    sel.value = '0';
    renderRef();
  }

  function renderRef() {
    const sel = els['ref-select'];
    const out = els['ref-out'];
    if (!sel || !out) return;
    const r = (runs || [])[Number(sel.value)];
    if (!r) { out.innerHTML = '<div class="empty">' + esc(T('ref.none')) + '</div>'; return; }
    const m = r.measured, d = r.device || {}, c = r.cfg || {};
    const rows = [
      '<div class="probe-num probe-num--measured"><b>' + num(m.gen_ts, 1) + '</b><span>tok/s</span></div>',
      '<p class="hint">' + fill(T('ref.headline'), { device: esc(String(r.device_id || '').replace(/_/g, ' ')) }) + '</p>',
      '<table class="probe-table"><tbody>',
      '<tr><th>' + esc(T('ref.vram')) + '</th><td>' + esc(String(d.vramGb || '—')) + ' GB · ' + esc(String(d.bandwidthGbs || '—')) + ' GB/s</td></tr>',
      '<tr><th>' + esc(T('ref.config')) + '</th><td>KV ' + esc(String(c.kvK || '—')) + '/' + esc(String(c.kvV || '—')) + ' · ctx ' + esc(String(c.ctx || '—')) + '</td></tr>',
      '<tr><th>' + esc(T('ref.peak')) + '</th><td>' + num(m.peak_mib, 0) + ' MiB</td></tr>',
      '<tr><th>' + esc(T('ref.engine')) + '</th><td>llama.cpp · CUDA</td></tr>',
      '<tr><th>' + esc(T('ref.runId')) + '</th><td><code>' + esc(String(r.run_id || '—')) + '</code></td></tr>',
      '</tbody></table>',
      '<p class="hint probe-warn">' + esc(T('ref.notYours')) + '</p>'
    ];
    out.innerHTML = rows.join('');
  }

  function wire() {
    if (els['probe-btn']) els['probe-btn'].addEventListener('click', onProbeClick);
    if (els['ref-select']) els['ref-select'].addEventListener('change', renderRef);
    if (typeof window !== 'undefined' && window.LokumI18n && window.LokumI18n.onChange) {
      window.LokumI18n.onChange(() => {
        if (lastReport) renderProbe();
        renderRef();
      });
    }
  }

  async function boot() {
    cacheEls();
    if (!els['probe-card']) return;
    wire();
    await loadRuns();
    buildRefSelect();
    loadCatalog();
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
    else boot();
  }
})();
