/* Lokum Core — i18n
 * Sözlük: i18n/strings.json, biçim [tr, en].
 * <html lang> güncellenir, localStorage'da kalıcı.
 * Eksik anahtar → anahtarın kendisi döner ve konsola uyarı yazılır (testte yakalanır).
 */
(function () {
  'use strict';

  const LANGS = ['tr', 'en'];
  const DEFAULT = 'tr';
  const LS_KEY = 'lokum.lang';
  const listeners = [];
  // init() asenkron; bundan önce T() çağıran katmanlar ham anahtar görür.
  // Bu söz, çevirinin hazır olduğunu bildirir.
  let readyResolve;
  const ready = new Promise((res) => { readyResolve = res; });
  let dict = null;
  let lang = DEFAULT;
  const missing = new Set();

  function normalize(l) {
    if (!l) return DEFAULT;
    const base = String(l).toLowerCase().slice(0, 2);
    return LANGS.includes(base) ? base : DEFAULT;
  }

  function fromUrl() {
    try {
      return new URLSearchParams(location.search).get('lang');
    } catch (e) {
      return null;
    }
  }

  function fromStore() {
    try {
      return localStorage.getItem(LS_KEY);
    } catch (e) {
      return null;
    }
  }

  function detect() {
    // Öncelik sırası: URL parametresi > kayıtlı tercih > tarayıcı dili.
    // URL en açık niyettir: paylaşılan bir ?lang=tr bağlantısı, kullanıcının
    // önceki tercihini ezmeli. Aksi halde linki alan kişi yanlış dilde açıyordu.
    const url = fromUrl();
    if (url) return normalize(url);
    const stored = fromStore();
    if (stored) return normalize(stored);
    // Tarayıcı diline göre varsayılan: TR tarayıcı → tr, diğerleri → en.
    const nav = (navigator.language || '').slice(0, 2);
    return nav === 'tr' ? 'tr' : 'en';
  }

  function t(key) {
    if (!dict) return key;
    const entry = dict[key];
    if (!entry) {
      missing.add(key);
      return key;
    }
    const idx = LANGS.indexOf(lang);
    return entry[idx] || entry[0] || key;
  }

  function apply() {
    document.documentElement.lang = lang;

    // Sekme başlığı ve meta açıklama da dile uyar; aksi halde EN içerik TR başlıkla görünür.
    if (dict['meta.title']) document.title = t('meta.title');
    const desc = document.querySelector('meta[name="description"]');
    if (desc && dict['meta.description']) desc.setAttribute('content', t('meta.description'));

    // data-i18n → textContent, data-i18n-html → innerHTML (biçimlendirme korunur).
    // DİKKAT: [data-i18n] seçicisi [data-i18n-html]'i yakalamaz — ikisi ayrı sorgulanır.
    document.querySelectorAll('[data-i18n]').forEach(function (el) {
      el.textContent = t(el.getAttribute('data-i18n'));
    });

    document.querySelectorAll('[data-i18n-html]').forEach(function (el) {
      el.innerHTML = t(el.getAttribute('data-i18n-html'));
    });

    // data-i18n-attr="placeholder:key;aria-label:key2"
    document.querySelectorAll('[data-i18n-attr]').forEach(function (el) {
      el.getAttribute('data-i18n-attr').split(';').forEach(function (pair) {
        const [attr, key] = pair.split(':').map(s => s && s.trim());
        if (attr && key) el.setAttribute(attr, t(key));
      });
    });

    document.querySelectorAll('[data-i18n-title]').forEach(function (el) {
      el.setAttribute('title', t(el.getAttribute('data-i18n-title')));
    });

    document.querySelectorAll('.lang-switch button').forEach(function (b) {
      b.setAttribute('aria-pressed', String(b.dataset.lang === lang));
    });

    listeners.forEach(fn => fn(lang));
  }

  function set(l, opts) {
    const next = normalize(l);
    if (next === lang && !(opts && opts.force)) return;
    lang = next;
    try {
      localStorage.setItem(LS_KEY, lang);
    } catch (e) { /* gizli mod */ }
    try {
      const u = new URL(location.href);
      u.searchParams.set('lang', lang);
      history.replaceState(null, '', u.toString());
    } catch (e) { /* file:// */ }
    apply();
  }

  function onChange(fn) {
    listeners.push(fn);
    return fn;
  }

  async function init() {
    const res = await fetch('i18n/strings.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error('i18n yüklenemedi: ' + res.status);
    const raw = await res.json();
    dict = {};
    for (const k of Object.keys(raw)) {
      if (k.startsWith('_')) continue;
      dict[k] = raw[k];
    }
    lang = detect();
    apply();
    wire();
    readyResolve();

    // test kancası
    window.__lokumI18n = {
      get lang() { return lang; },
      get missing() { return Array.from(missing); },
      keys: () => Object.keys(dict),
      t, set
    };
  }

  function wire() {
    document.querySelectorAll('.lang-switch button').forEach(function (b) {
      b.addEventListener('click', function () {
        set(b.dataset.lang);
      });
    });
  }

  window.LokumI18n = { init, t, set, onChange, ready, get lang() { return lang; }, LANGS };

  // yükle
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () {
      init().catch(function (e) {
        console.error('[i18n]', e);
      });
    });
  } else {
    init().catch(function (e) {
      console.error('[i18n]', e);
    });
  }
})();
