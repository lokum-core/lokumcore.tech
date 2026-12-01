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
  let mirror = null;

  /* Manifest garantileri sırayla bu anahtarlardan çevrilir. Anahtarlar bilerek
   * harfiyen yazılı: ölü-anahtar testi çevirilerin sözlükte kalmasını izliyor.
   * Manifest'e garanti eklenirse buraya da eklenir (pariteyi test kilitleyen). */
  const GUARANTEE_KEYS = [
    'dl.g1', 'dl.g2', 'dl.g3', 'dl.g4', 'dl.g5', 'dl.g6', 'dl.g7'
  ];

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

  function fmtGib(b) {
    if (!b) return '—';
    return (b / 1073741824).toFixed(2) + ' GiB';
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

    const mk = (list, label, first) => {
      if (!list.length) return '';
      /* Bölüm başlığındaki cümle kartın içinde tekrarlanmıyor; ilk blok üst boşluğunu sıfırlıyor. */
      return '<p class="card-label" style="margin-top:' + (first ? 0 : 14) + 'px"><span>' + esc(label) + '</span></p>' +
        '<div class="proof-scroll"><table class="proof-table"><thead><tr>' +
        '<th>' + esc(T('dl.thPlatform')) + '</th><th>' + esc(T('dl.thSize')) + '</th><th>SHA-256</th><th></th></tr></thead><tbody>' +
        list.map(b =>
          '<tr><td>' + esc(b.os) + ' · ' + esc(b.arch) + '</td>' +
          '<td>' + fmtSize(b.size_bytes) + '</td>' +
          '<td style="max-width:220px;word-break:break-all"><code>' + esc(b.sha256.slice(0, 24)) + '…</code></td>' +
          '<td><a href="' + BASE + esc(b.file) + '" download class="btn" style="padding:5px 10px;font-size:11px">' + esc(T('dl.download')) + '</a></td>' +
          '</tr>').join('') +
        '</tbody></table></div>';
    };

    const mine = mk(preferred, os ? T('dl.yours') : T('dl.all'), true);
    out.innerHTML =
      mine +
      (others.length ? mk(others, T('dl.others'), !mine) : '') +
      '<ul class="risks" style="margin-top:14px">' +
      (manifest.guarantees || []).map((g, i) => {
        /* Metnin asıl kaynağı manifest (Go tarafı). Çeviri yoksa İngilizce
         * metne düşeriz; test, her garanti için çeviri olduğunu doğrular. */
        const key = GUARANTEE_KEYS[i];
        const tr = key ? T(key) : null;
        return '<li data-sev="info"><span class="rtag">✓</span><span>' +
          esc(tr && tr !== key ? tr : g) + '</span></li>';
      }).join('') +
      '</ul>' +
      '<p class="hint">' + esc(T('dl.unsigned')) + '</p>' +
      '<p class="hint"><a href="https://github.com/lokum-core/lokumcore.tech/tree/main/lokumrun" target="_blank" rel="noreferrer">' +
      esc(T('dl.source')) + '</a></p>';
  }

  /* Model dosyası: kataloğun SHA-256 pinini yayınladığımız dosyanın kendi
   * kopyamızda duran hali. İddia küçük ve doğru: indirdiğin bayt = pinlediğimiz
   * özet — ve ölçtüğümüz dosyanın kendisi. Kimlikler kamuya açık veride anonim;
   * ham kayıt laboratuvar kanıt kartlarında. */
  function renderMirror() {
    const out = document.getElementById('mirror-slot');
    if (!out) return;
    const head = '<p class="card-label"><span>' + esc(T('mir.kicker')) + '</span></p>';
    const files = (mirror && Array.isArray(mirror.files)) ? mirror.files : [];
    if (!files.length) {
      out.innerHTML = head + '<div class="empty">' + esc(T('mir.unavailable')) + '</div>';
      return;
    }
    const rel = (mirror.release && mirror.release.url) || '#';
    const sum = (mirror.release && mirror.release.sums_url) || rel;
    const rows = files.map(f =>
      '<tr><td><code>' + esc(f.file) + '</code></td>' +
      '<td>' + fmtGib(f.size_bytes) + '</td>' +
      '<td>' + esc(f.license || '—') + '</td>' +
      '<td style="max-width:220px;word-break:break-all"><code>' + esc(String(f.sha256 || '').slice(0, 24)) + '…</code></td>' +
      '<td><a href="' + esc(f.download_url) + '" target="_blank" rel="noreferrer" class="btn" style="padding:5px 10px;font-size:11px">' +
      esc(T('mir.download')) + '</a></td></tr>').join('');

    const skipped = (mirror.not_mirrored || []).map(s =>
      '<li data-sev="info"><span class="rtag">—</span><span>' +
      esc(T('mir.skipped').replace('{file}', s.file).replace('{license}', s.license || '')
        .replace('{size}', fmtGib(s.size_bytes))) + '</span></li>').join('');

    out.innerHTML = head +
      '<p class="hint" style="margin-top:0">' + esc(T('mir.intro')) + '</p>' +
      '<div class="proof-scroll"><table class="proof-table"><thead><tr>' +
      '<th>' + esc(T('dl.thFile')) + '</th><th>' + esc(T('dl.thSizeL')) + '</th><th>' + esc(T('dl.thLicense')) + '</th><th>SHA-256</th><th></th></tr></thead>' +
      '<tbody>' + rows + '</tbody></table></div>' +
      '<p class="hint">' + esc(T('mir.verify')) + '</p>' +
      '<ul class="risks">' +
      '<li data-sev="info"><span class="rtag">i</span><span>' + esc(T('mir.note')) + '</span></li>' +
      skipped +
      '</ul>' +
      '<p class="hint"><a href="' + esc(sum) + '" target="_blank" rel="noreferrer">' + esc(T('mir.sums')) +
      '</a> · <a href="' + esc(rel) + '" target="_blank" rel="noreferrer">' + esc(T('mir.release')) + '</a></p>';
  }

  function renderAll() {
    render();
    renderMirror();
  }

  async function boot() {
    const grab = (url) => fetch(url, { cache: 'no-cache' })
      .then(r => { if (!r.ok) throw new Error(r.status); return r.json(); })
      .catch(() => null);
    const [mf, mm] = await Promise.all([
      grab('data/tool_manifest.json'),
      grab('data/model_mirror.json')
    ]);
    manifest = mf;
    mirror = mm;
    renderAll();
    if (window.LokumI18n && window.LokumI18n.onChange) {
      window.LokumI18n.onChange(renderAll);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
