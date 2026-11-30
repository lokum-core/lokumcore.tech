/* Lokum Core — indirme bölümü
 *
 * Binaries `data/tool_manifest.json`'dan gelir; kaynak: dist/SHA256SUMS.json.
 * Dosyalar `tools/` altına yüklenir (repo'ya ~46 MB ekler). Manifest yoksa bölüm
 * cenaze yerine dürüstçe "henüz yayınlanmadı" der ve kapanmaz.
 */
(function () {
  'use strict';

  const T = (k) => (window.LokumI18n ? window.LokumI18n.t(k) : k);
  const BASE = 'tools/';
  let manifest = null;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  function detectOS() {
    const ua = navigator.userAgent;
    if (/Windows/i.test(ua)) return 'windows';
    if (/Mac OS X|Macintosh/i.test(ua)) return 'darwin';
    if (/Linux|X11/i.test(ua)) return 'linux';
    return null;
  }

  function fmtSize(b) {
    if (!b) return '—';
    return (b / 1048576).toFixed(1) + ' MB';
  }

  function render() {
    const out = document.getElementById('download-slot');
    if (!out) return;

    if (!manifest) {
      out.innerHTML = '<div class="empty">' + esc(T('dl.unavailable')) + '</div>';
      return;
    }

    const os = detectOS();
    const rows = manifest.binaries.filter(b => b.sha256 && b.sha256 !== 'PLACEHOLDER');
    const preferred = rows.filter(b => !os || b.os === os);
    const others = rows.filter(b => os && b.os !== os);

    const mk = (list, label) => {
      if (!list.length) return '';
      return '<p class="card-label" style="margin-top:14px"><span>' + esc(label) + '</span></p>' +
        '<div class="proof-scroll"><table class="proof-table"><thead><tr>' +
        '<th>Platform</th><th>Boyut</th><th>SHA-256</th><th></th></tr></thead><tbody>' +
        list.map(b =>
          '<tr><td>' + esc(b.os) + ' · ' + esc(b.arch) + '</td>' +
          '<td>' + fmtSize(b.size_bytes) + '</td>' +
          '<td style="max-width:220px;word-break:break-all"><code>' + esc(b.sha256.slice(0, 24)) + '…</code></td>' +
          '<td><a href="' + BASE + esc(b.file) + '" download class="btn" style="padding:5px 10px;font-size:11px">' + esc(T('dl.download')) + '</a></td>' +
          '</tr>').join('') +
        '</tbody></table></div>';
    };

    out.innerHTML =
      '<p class="hint" style="margin-top:0">' + esc(T('dl.intro')) + '</p>' +
      mk(preferred, os ? T('dl.yours') : T('dl.all')) +
      (others.length ? mk(others, T('dl.others')) : '') +
      '<ul class="risks" style="margin-top:14px">' +
      (manifest.guarantees || []).map(g =>
        '<li data-sev="info"><span class="rtag">✓</span><span>' + esc(g) + '</span></li>').join('') +
      '</ul>' +
      '<p class="hint">' + esc(T('dl.unsigned')) + '</p>' +
      '<p class="hint"><a href="https://github.com/lokum-core/lokumcore.tech/tree/main/lokumrun" target="_blank" rel="noreferrer">' +
      esc(T('dl.source')) + '</a></p>';
  }

  async function boot() {
    try {
      manifest = await fetch('data/tool_manifest.json', { cache: 'no-cache' }).then(r => {
        if (!r.ok) throw new Error(r.status);
        return r.json();
      });
    } catch (e) {
      manifest = null;
    }
    render();
    if (window.LokumI18n && window.LokumI18n.onChange) {
      window.LokumI18n.onChange(render);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
