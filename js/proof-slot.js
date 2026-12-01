/* Lokum Core — kanıt yuvası arayüzü
 *
 * Panelde "Tam denetim" düğmesi: uygulama indirme + hash dönüşü bekleme +
 * dosya sürükleme yedeği. Sonuç geldiğinde panel ÖLÇÜM rozetleriyle yeniden çizilir.
 */
(function () {
  'use strict';

  const T = (k) => (window.LokumI18n ? window.LokumI18n.t(k) : k);

  const state = {
    card: null,
    verified: null,
    error: null,
    idMatch: null
  };

  const els = {};
  let onChange = null;

  function cacheEls() {
    els.wrap = document.getElementById('proof-slot');
    els.out = document.getElementById('proof-out');
    els.drop = document.getElementById('proof-drop');
    els.file = document.getElementById('proof-file');
    els.status = document.getElementById('proof-status');
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  async function accept(raw, source) {
    state.error = null;
    state.card = null;
    state.verified = null;
    state.idMatch = null;

    const res = window.LokumProof.verify(raw);
    if (!res.ok) {
      state.error = res.errors.join(' · ');
      render();
      return;
    }
    state.card = res.card;
    state.verified = true;
    // Kart kimliğini yeniden üret — uydurma kart tespiti
    try {
      const again = await window.LokumProof.recomputeCardID(res.card);
      state.idMatch = again ? (again === res.card.card_id) : null;
    } catch (e) {
      state.idMatch = null;
    }
    state.source = source;
    render();
    // Callback'i ÇAĞRI ANINDA çöz: panel asenkron kuruluyor, init anında
    // window.__onProofAccepted henüz tanımlı olmayabilir.
    const cb = onChange || window.__onProofAccepted;
    if (typeof cb === 'function') cb(res.card);
  }

  function render() {
    if (!els.out) return;
    if (state.error) {
      els.out.innerHTML =
        '<div class="empty" role="alert"><b>' + esc(T('proof.rejected')) + '</b><br>' +
        esc(state.error) + '</div>';
      return;
    }
    if (!state.card) {
      els.out.innerHTML = '<div class="empty">' + esc(T('proof.empty')) + '</div>';
      return;
    }
    const c = state.card;
    const m = c.measured || {};
    const d = c.device || {};
    const gpu = (d.gpus && d.gpus[0]) || {};
    const rows = [];

    rows.push(row(T('proof.cardId'), esc(c.card_id) +
      (state.idMatch === true ? ' <span class="tier tier--measured">' + esc(T('proof.idVerified')) + '</span>'
        : state.idMatch === false ? ' <span class="tier tier--none">' + esc(T('proof.idMismatch')) + '</span>' : '')));
    rows.push(row(T('proof.source'), esc(state.source || '—') +
      (state.source === 'lokumrun://' ? ' <span class="note">' + esc(T('proof.hashNote')) + '</span>' : '')));
    rows.push(row(T('proof.time'), esc((c.created_at || '').replace('T', ' ').replace('Z', ' UTC'))));
    rows.push(row(T('c.gpu'), esc(gpu.name || '—') +
      (gpu.vram_total_mib ? ' · ' + Math.round(gpu.vram_total_mib) + ' MiB' : ''),
      'tier--measured', T('tier.measured')));
    if (c.model) {
      rows.push(row(T('proof.model'), esc(c.model.file || '') + (c.model.quant ? ' · ' + esc(c.model.quant) : ''),
        'tier--measured', T('tier.measured')));
      if (c.model.sha256) {
        rows.push(row('SHA-256', '<code>' + esc(c.model.sha256.slice(0, 24)) + '…</code>',
          'tier--measured', T('tier.measured')));
      }
    }
    if (c.params) {
      rows.push(row(T('proof.params'),
        'ctx=' + c.params.ctx + ' · kv=' + esc(c.params.kv_k) + '/' + esc(c.params.kv_v) +
        ' · ngl=' + c.params.n_gpu_layers, 'tier--measured', T('tier.measured')));
    }
    if (m.peak_vram_mib) {
      rows.push(row(T('proof.peak'),
        Math.round(m.peak_vram_mib) + ' MiB' + (m.peak_delta_mib ? ' (+' + Math.round(m.peak_delta_mib) + ')' : ''),
        'tier--measured', T('tier.measured')));
    }
    if (m.gen_tokens_per_sec) {
      rows.push(row(T('proof.speed'), m.gen_tokens_per_sec.toFixed(2) + ' ' + T('r.tok'),
        'tier--measured', T('tier.measured')));
    }
    // Güç yalnız ölçüldüyse satır var; yoksa satır hiç oluşmaz (ölçmediysek iddia yok).
    if (m.power_decode_avg_w) {
      const pw = m.power_decode_avg_w.toFixed(0) + ' W';
      const pk = m.power_decode_peak_w ? ' · ' + T('proof.powerPeak') + ' ' + m.power_decode_peak_w.toFixed(0) + ' W' : '';
      rows.push(row(T('proof.power'), pw + pk, 'tier--measured', T('tier.measured')));
    }
    if (m.load_s) {
      rows.push(row(T('proof.load'), m.load_s.toFixed(2) + ' s',
        'tier--measured', T('tier.measured')));
    }
    rows.push(row(T('proof.verdict'),
      '<span class="verdict verdict--' + esc(c.verdict) + '">' + esc(T('v.' + c.verdict)) + '</span>'));

    const warns = [];
    if (c.confidence === 'detected_only') warns.push(T('proof.detectedOnly'));
    (c.notes || []).forEach(n => warns.push(n));
    (d.warnings || []).forEach(w => warns.push(w));

    els.out.innerHTML =
      '<p class="card-label"><span>' + esc(T('proof.title')) + '</span>' +
      '<span class="tier tier--' + (c.confidence === 'measured' ? 'measured' : 'inferred') + ' card-label-end">' +
      esc(T('proof.' + (c.confidence === 'measured' ? 'measured' : 'detected'))) + '</span></p>' +
      '<dl class="rows">' + rows.join('') + '</dl>' +
      (warns.length ? '<ul class="risks">' +
        warns.map(w => '<li data-sev="info"><span class="rtag">i</span><span>' + esc(w) + '</span></li>').join('') +
        '</ul>' : '');
  }

  function row(k, v, tierClass, tierText) {
    return '<div class="row"><dt>' + esc(k) + '</dt><dd>' + v + '</dd>' +
      (tierClass ? '<span class="tier ' + tierClass + '">' + esc(tierText) + '</span>' : '<span></span>') +
      '</div>';
  }

  function wire() {
    const file = els.file;
    if (file) {
      file.addEventListener('change', async function () {
        const f = this.files && this.files[0];
        if (!f) return;
        try {
          const raw = await window.LokumProof.readFile(f);
          await accept(raw, f.name);
        } catch (e) {
          state.error = e.message;
          render();
        }
      });
    }

    if (els.drop) {
      ['dragenter', 'dragover'].forEach(ev =>
        els.drop.addEventListener(ev, e => {
          e.preventDefault();
          els.drop.classList.add('is-over');
        }));
      ['dragleave', 'drop'].forEach(ev =>
        els.drop.addEventListener(ev, e => {
          e.preventDefault();
          els.drop.classList.remove('is-over');
        }));
      els.drop.addEventListener('drop', async e => {
        const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
        if (!f) return;
        try {
          const raw = await window.LokumProof.readFile(f);
          await accept(raw, f.name);
        } catch (err) {
          state.error = err.message;
          render();
        }
      });
    }

    // Hash dönüşü — sayfa açılışında bir kez
    const raw = window.LokumProof.decodeHash(location.hash);
    if (raw) {
      accept(raw, 'lokumrun://').then(() => {
        // Adres çubuğunu temizle: donanım bilgisi geri tuşunda görünmesin
        try {
          history.replaceState(null, '', location.pathname + location.search);
        } catch (e) { /* yoksay */ }
      });
    } else {
      render();
    }
  }

  async function init(cb) {
    onChange = cb || null;
    cacheEls();
    if (!window.LokumProof) {
      console.error('[proof] LokumProof yüklenmedi');
      return;
    }
    // Çeviri asenkron yükleniyor. Hazır olmadan çizersek ham anahtarlar görünür.
    if (window.LokumI18n && window.LokumI18n.ready) {
      await window.LokumI18n.ready;
      // Dil değişince kart da yeniden çizilsin
      window.LokumI18n.onChange(function () { render(); });
    }
    wire();
    window.LokumProofSlot = { state, accept, render };
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => init(window.__onProofAccepted));
  } else {
    init(window.__onProofAccepted);
  }
})();
