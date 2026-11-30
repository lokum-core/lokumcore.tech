/* Lokum Core — KV kalibrasyonu
 *
 * data/kv_scaling.json: 2048–32768 arası ölçülmüş VRAM artışı ile teorik formülün
 * karşılaştırması. Panel bu oranı (1.18) çözücüde uygular; bu bölüm kanıtı gösterir.
 */
(function () {
  'use strict';

  const T = (k) => (window.LokumI18n ? window.LokumI18n.t(k) : k);
  let data = null;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  function render() {
    const out = document.getElementById('kv-table');
    if (!out) return;
    if (!data || !data.measured_rows || !data.measured_rows.length) {
      out.innerHTML = '<div class="empty">' + esc(T('kv.unavailable')) + '</div>';
      return;
    }

    const rows = data.measured_rows;
    const base = rows[0];
    const body = rows.map(r => {
      const dObs = r.delta_vram_mib - base.delta_vram_mib;
      const dPred = r.predicted_kv_mib - base.predicted_kv_mib;
      const ratio = dPred > 0 ? (dObs / dPred) : null;
      return '<tr><td>' + r.ctx + '</td>' +
        '<td><b>' + r.delta_vram_mib.toFixed(0) + ' MiB</b></td>' +
        '<td class="muted">' + r.predicted_kv_mib.toFixed(1) + ' MiB</td>' +
        '<td>' + (ratio ? ratio.toFixed(2) + '×' : '—') + '</td></tr>';
    }).join('');

    const slope = data.slope_observed_mib_per_token != null
      ? '<p class="hint">' + esc(T('kv.slope')) + ': ' +
        esc(T('kv.observed')) + ' ' + data.slope_observed_mib_per_token.toFixed(5) + ' MiB/token · ' +
        esc(T('kv.predicted')) + ' ' + data.slope_predicted_mib_per_token.toFixed(5) + ' MiB/token</p>'
      : '';

    out.innerHTML =
      '<div class="proof-scroll"><table class="proof-table"><thead><tr>' +
      '<th>' + esc(T('kv.th.ctx')) + '</th>' +
      '<th>' + esc(T('kv.th.delta')) + '</th>' +
      '<th>' + esc(T('kv.th.formula')) + '</th>' +
      '<th>' + esc(T('kv.th.ratio')) + '</th>' +
      '</tr></thead><tbody>' + body + '</tbody></table></div>' +
      slope +
      '<p class="hint"><b>' + esc(T('kv.correction')) + ':</b> ' +
      data.recommended_kv_correction.toFixed(2) + '×</p>';
  }

  async function boot() {
    try {
      data = await fetch('data/kv_scaling.json', { cache: 'no-cache' }).then(r => {
        if (!r.ok) throw new Error(r.status);
        return r.json();
      });
    } catch (e) {
      const out = document.getElementById('kv-table');
      if (out) out.innerHTML = '<div class="empty">' + esc(T('kv.unavailable')) + '</div>';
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
