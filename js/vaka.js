/* Lokum Core - Verimlilik vaka calismasi (2 Ara 2026)
 *
 * data/vaka_verimlilik.json: kurucu donaniminda (RTX 2080 + RTX 3060) olculmus
 * stok vs kilitli VF profili kosulari. Ham CSV'ler data/vaka/ altinda.
 * Bu bolum tek seferlik bir vaka calismasidir; canli kataloga karistirilmaz.
 */
(function () {
  'use strict';

  const T = (k) => (window.LokumI18n ? window.LokumI18n.t(k) : k);
  const L = () => (window.LokumI18n && window.LokumI18n.lang === 'en' ? 'en' : 'tr');
  let data = null;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  function nf(v, d) {
    return Number(v).toLocaleString('tr-TR', { minimumFractionDigits: d, maximumFractionDigits: d });
  }

  function render() {
    const out = document.getElementById('vaka-table');
    if (!out) return;
    if (!data || !data.runs || !data.runs.length) {
      out.innerHTML = '<div class="empty">' + esc(T('vaka.unavailable')) + '</div>';
      return;
    }

    const lang = L();
    const body = data.runs.map(r =>
      '<tr><td>' + esc(r.gpu) + '</td>' +
      '<td>' + esc((r.config || {})[lang]) + '</td>' +
      '<td>' + nf(r.start_c, 1) + ' → <b>' + nf(r.peak_c, 1) + '</b></td>' +
      '<td>%' + r.fan_peak_pct + '</td>' +
      '<td>' + nf(r.power_avg_w, 1) + ' / ' + nf(r.power_peak_w, 1) + '</td>' +
      '<td>' + nf(r.tg_tps, 1) + '</td>' +
      '<td><b>' + nf(r.j_per_token, 2) + '</b></td>' +
      '<td class="muted">' + esc((r.throttle || {})[lang]) + '</td>' +
      '<td><a href="' + esc(r.csv) + '" download>' + esc(T('vaka.raw')) + '</a></td></tr>'
    ).join('');

    out.innerHTML =
      '<div class="proof-scroll"><table class="proof-table"><thead><tr>' +
      '<th>' + esc(T('vaka.th.gpu')) + '</th>' +
      '<th>' + esc(T('vaka.th.config')) + '</th>' +
      '<th>' + esc(T('vaka.th.temp')) + '</th>' +
      '<th>' + esc(T('vaka.th.fan')) + '</th>' +
      '<th>' + esc(T('vaka.th.power')) + '</th>' +
      '<th>' + esc(T('vaka.th.tg')) + '</th>' +
      '<th>' + esc(T('vaka.th.jtok')) + '</th>' +
      '<th>' + esc(T('vaka.th.throttle')) + '</th>' +
      '<th></th>' +
      '</tr></thead><tbody>' + body + '</tbody></table></div>' +
      '<p class="hint">' + esc(T('vaka.finding')) + '</p>' +
      '<p class="method-note">' + esc(T('vaka.method')) + '</p>' +
      '<ul class="hint">' + (data.limits[lang] || data.limits.tr || []).map(l => '<li>' + esc(l) + '</li>').join('') + '</ul>';
  }

  async function boot() {
    try {
      data = await fetch('data/vaka_verimlilik.json', { cache: 'no-cache' }).then(r => {
        if (!r.ok) throw new Error(r.status);
        return r.json();
      });
    } catch (e) {
      const out = document.getElementById('vaka-table');
      if (out) out.innerHTML = '<div class="empty">' + esc(T('vaka.unavailable')) + '</div>';
      return;
    }
    render();
    if (window.LokumI18n && window.LokumI18n.onChange) window.LokumI18n.onChange(render);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
