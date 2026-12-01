/* Lokum Core — istatistik bölümü
 *
 * Kaynak: data/statistics.json (analyze_runs.py üretir, lokum-eval deposu).
 * İlke: p değeri ve güven aralığı olmadan hiçbir fark "iyi" diye sunulmaz.
 */
(function (root, factory) {
  const api = factory();
  // Testler wilson95'i Node'dan ister (js/solver.js ile aynı kalıp).
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.LokumStats = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const T = (k) => (
    typeof window !== 'undefined' && window.LokumI18n ? window.LokumI18n.t(k) : k);
  let data = null;

  /* %95 Wilson skoru aralığı — bağımlılık yok, z = 1.96.
   * Wilson seçildi: n küçükken (burada 3–20 birim) normal yaklaşım aralığı
   * yapay biçimde daraltıyor, hatta 0/n'de boşluk üretiyordu.
   * Dönüş: {lo, hi} yüzde, 1 onelik; n <= 0 → null. */
  function wilson95(x, n) {
    const N = Number(n);
    if (!Number.isFinite(N) || N <= 0) return null;
    const K = Math.max(0, Math.min(N, Number(x) || 0));
    const z = 1.96;
    const z2 = z * z;
    const p = K / N;
    const den = 1 + z2 / N;
    const centre = (p + z2 / (2 * N)) / den;
    const margin = (z / den) * Math.sqrt((p * (1 - p)) / N + z2 / (4 * N * N));
    const pct = (v) => Math.round(Math.max(0, Math.min(1, v)) * 1000) / 10;
    return { lo: pct(centre - margin), hi: pct(centre + margin) };
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  function pFmt(p) {
    if (p === 0) return '< 1e-6';
    if (p < 0.001) return p.toExponential(1);
    return p.toFixed(3);
  }

  function verdict(p) {
    if (p < 0.001) return { cls: 'tier--measured', txt: T('stat.strong') };
    if (p < 0.05) return { cls: 'tier--partial', txt: T('stat.sig') };
    return { cls: 'tier--inferred', txt: T('stat.ns') };
  }

  /* Satır içi açıklamalar: ham sayı tek başına bir şey ifade etmez.
   * Şablon i18n'den gelir, {yer tutucu} lar burada dolar. */
  function fill(key, map) {
    let s = T(key);
    for (const [k, v] of Object.entries(map)) s = s.split('{' + k + '}').join(v);
    return s;
  }

  const expRun = (r) => fill('stat.exp.run', {
    run: r.run_id.replace('_extended', ''), correct: r.mc_correct, n: r.mc_n,
    pct: r.mc_pct == null ? '—' : r.mc_pct,
    ci: '[' + r.ci95_low + ', ' + r.ci95_high + ']'
  });
  const expPair = (p) => fill('stat.exp.pair', {
    a: p.a.replace('_extended', ''), b: p.b.replace('_extended', ''), n: p.n,
    oa: p.only_a, ob: p.only_b, p: pFmt(p.p_exact)
  });
  /* Kısıt kimliği → tanım anahtarı: "detectable_format:title" →
   * "cons.def.detectable_format.title". Açıklama önce neye bakıldığını,
   * sonra sayıyı, sonra aralığı söylemeli; ham yüzde tek başına yetmez. */
  const consKey = (id) => 'cons.def.' + String(id).replace(/:/g, '.');
  const expCons = (c) => {
    const w = wilson95(c.pass, c.total);
    return fill('stat.exp.cons', {
      def: T(consKey(c.constraint)),
      c: c.constraint, pass: c.pass, total: c.total,
      pct: c.pct == null ? '—' : c.pct,
      lo: w ? w.lo.toFixed(1) : '—',
      hi: w ? w.hi.toFixed(1) : '—'
    });
  };

  const toggleCell = () =>
    '<td><button type="button" class="stat-toggle" aria-expanded="false" title="' +
    esc(T('stat.why')) + '">?</button></td>';
  const detailRow = (text, cols) =>
    '<tr class="stat-detail-row"><td colspan="' + cols + '">' +
    '<div class="stat-explain" hidden>' + esc(text) + '</div></td></tr>';

  // Tıklama delegasyonu: her tablo için bir dinleyici, yeniden çizimde kaybolmaz
  function wire(container) {
    if (!container || container.__wired) return;
    container.__wired = true;
    container.addEventListener('click', (e) => {
      const btn = e.target.closest('.stat-toggle');
      if (!btn) return;
      const row = btn.closest('tr');
      const detail = row && row.nextElementSibling;
      const box = detail && detail.querySelector('.stat-explain');
      if (!box) return;
      const open = btn.getAttribute('aria-expanded') === 'true';
      btn.setAttribute('aria-expanded', String(!open));
      box.hidden = open;
    });
  }

  function render() {
    const runs = document.getElementById('stat-runs');
    const pairs = document.getElementById('stat-pairs');
    const cons = document.getElementById('stat-cons');
    if (!runs || !data) return;

    // 1) Koşumlar + Wilson GA
    runs.innerHTML =
      '<div class="proof-scroll"><table class="proof-table"><thead><tr>' +
      '<th>' + esc(T('stat.th.run')) + '</th>' +
      '<th>' + esc(T('stat.th.mc')) + '</th><th>%</th>' +
      '<th>' + esc(T('stat.th.ci')) + '</th>' +
      '<th>' + esc(T('stat.th.cons')) + '</th>' +
      '<th>' + esc(T('stat.th.consPct')) + '</th><th></th>' +
      '</tr></thead><tbody>' +
      data.runs.map(r =>
        '<tr><td>' + esc(r.run_id.replace('_extended', '')) + '</td>' +
        '<td>' + r.mc_correct + '/' + r.mc_n + '</td>' +
        '<td><b>' + (r.mc_pct == null ? '—' : r.mc_pct) + '</b></td>' +
        '<td class="muted">[' + r.ci95_low + ', ' + r.ci95_high + ']</td>' +
        '<td>' + r.cons_pass + '/' + r.cons_total + '</td>' +
        '<td>' + (r.cons_pct == null ? '—' : r.cons_pct) + '</td>' +
        toggleCell() + '</tr>' +
        detailRow(expRun(r), 7)
      ).join('') +
      '</tbody></table></div>';
    wire(runs);

    // 2) McNemar çiftleri
    const sig = data.pairs.slice().sort((a, b) => a.p_exact - b.p_exact);
    pairs.innerHTML =
      '<div class="proof-scroll"><table class="proof-table"><thead><tr>' +
      '<th>A</th><th>B</th><th>n</th>' +
      '<th>' + esc(T('stat.th.onlyA')) + '</th>' +
      '<th>' + esc(T('stat.th.onlyB')) + '</th>' +
      '<th>Δ</th><th>p</th><th></th><th></th>' +
      '</tr></thead><tbody>' +
      sig.map(p => {
        const v = verdict(p.p_exact);
        return '<tr><td>' + esc(p.a.replace('_extended', '')) + '</td>' +
          '<td>' + esc(p.b.replace('_extended', '')) + '</td>' +
          '<td>' + p.n + '</td>' +
          '<td>' + p.only_a + '</td><td>' + p.only_b + '</td>' +
          '<td><b>' + (p.delta_pp > 0 ? '+' : '') + p.delta_pp + '</b></td>' +
          '<td class="muted">' + pFmt(p.p_exact) + '</td>' +
          '<td><span class="tier ' + v.cls + '">' + esc(v.txt) + '</span></td>' +
          toggleCell() + '</tr>' +
          detailRow(expPair(p), 9);
      }).join('') +
      '</tbody></table></div>';
    wire(pairs);

    // 3) Kısıt türü başına (ilk model)
    const firstRun = data.runs[0] && data.runs[0].run_id;
    const mine = (data.constraints || []).filter(c => c.run_id === firstRun);
    if (mine.length) {
      cons.innerHTML =
        '<p class="hint">' + esc(T('stat.consNote')) + '</p>' +
        '<div class="proof-scroll"><table class="proof-table"><thead><tr>' +
        '<th>' + esc(T('stat.constraint')) + '</th><th>' + esc(T('stat.pass')) + '</th><th>%</th><th></th>' +
        '</tr></thead><tbody>' +
        mine.sort((a, b) => (b.pct || 0) - (a.pct || 0)).map(c =>
          '<tr><td>' + esc(c.constraint) + '</td>' +
          '<td>' + c.pass + '/' + c.total + '</td>' +
          '<td><b>' + (c.pct == null ? '—' : c.pct) + '</b></td>' +
          toggleCell() + '</tr>' +
          detailRow(expCons(c), 4)
        ).join('') +
        '</tbody></table></div>';
      wire(cons);
    }
  }

  async function boot() {
    try {
      data = await fetch('data/statistics.json', { cache: 'no-cache' }).then(r => {
        if (!r.ok) throw new Error(r.status);
        return r.json();
      });
    } catch (e) {
      const runs = document.getElementById('stat-runs');
      if (runs) runs.innerHTML = '<div class="empty">' + esc(T('stat.unavailable')) + '</div>';
      return;
    }
    render();
    if (window.LokumI18n && window.LokumI18n.onChange) window.LokumI18n.onChange(render);
  }

  // Node (test) tarafında DOM yok: yalnız saf yardımcılar dışa açılır.
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', boot);
    } else {
      boot();
    }
  }

  return { wilson95, consKey };
});
