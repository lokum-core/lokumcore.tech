/* Site kabul testleri — "hiçbir hatalı fonksiyon kabul edilemez" kuralının ölçümü.
 *
 * Çalıştırma:
 *   1) python -m http.server 8731 --bind 127.0.0.1   (proje kökünde)
 *   2) node tests/site.test.js
 *
 * Tarayıcı: Chrome (puppeteer yoksa atlanır). Framework yok, node:test yeter.
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const BASE = process.env.LOKUM_BASE || 'http://127.0.0.1:8731';
const LANGS = ['tr', 'en'];

/* ---------- yardımcı: HTML içinden gerçek metin ---------- */
function readIndex() {
  return fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
}

function htmlFiles() {
  return fs.readdirSync(ROOT).filter(f => f.endsWith('.html'));
}

/* ---------- 1. i18n anahtar bütünlüğü (tarayıcısız) ---------- */
test('i18n: tr ve en anahtar kümeleri birebir eşit', () => {
  const dict = JSON.parse(fs.readFileSync(path.join(ROOT, 'i18n/strings.json'), 'utf8'));
  const keys = Object.keys(dict).filter(k => !k.startsWith('_'));
  assert.ok(keys.length > 50, 'sözlük çok küçük: ' + keys.length);

  const bad = [];
  for (const k of keys) {
    const e = dict[k];
    if (!Array.isArray(e) || e.length !== 2) bad.push(`${k}: dizi değil veya 2 eleman değil`);
    else if (typeof e[0] !== 'string' || typeof e[1] !== 'string') bad.push(`${k}: eleman string değil`);
    else if (!e[0].trim()) bad.push(`${k}: tr boş`);
    else if (!e[1].trim()) bad.push(`${k}: en boş`);
  }
  assert.deepStrictEqual(bad, [], 'sözlük kusurları:\n' + bad.join('\n'));
});

test('i18n: index.html içindeki her data-i18n anahtarı sözlükte var', () => {
  const dict = JSON.parse(fs.readFileSync(path.join(ROOT, 'i18n/strings.json'), 'utf8'));
  const html = readIndex();
  const used = new Set();
  for (const m of html.matchAll(/data-i18n(?:-attr|-title)?="([^"]+)"/g)) {
    // data-i18n-attr="placeholder:key" biçimi
    const raw = m[1];
    if (raw.includes(':')) raw.split(';').forEach(p => used.add(p.split(':')[1].trim()));
    else used.add(raw);
  }
  const missing = [...used].filter(k => !dict[k]);
  assert.deepStrictEqual(missing, [], 'HTML anahtarı sözlükte yok: ' + missing.join(', '));
});

test('i18n: sözlükteki her anahtar kullanılıyor (ölü anahtar yok)', () => {
  const dict = JSON.parse(fs.readFileSync(path.join(ROOT, 'i18n/strings.json'), 'utf8'));
  const html = readIndex();
  const panel = fs.readFileSync(path.join(ROOT, 'js/panel.js'), 'utf8');
  const solver = fs.readFileSync(path.join(ROOT, 'js/solver.js'), 'utf8');
  const extra = ['js/i18n.js', 'js/proof.js', 'js/proof-slot.js', 'js/download.js', 'js/stats.js', 'js/kv.js', 'js/vaka.js', 'js/probe-ui.js', 'js/readouts.js']
    .map(f => fs.readFileSync(path.join(ROOT, f), 'utf8')).join('');
  const all = html + panel + solver + extra;
  // Dinamik aileler: kodda harfiyen geçmez, veriden ya da değişkenden kurulur.
  // v.* = verdict, tier.* = confidence, note.* = katalog noteKey değerleri.
  const DYNAMIC = /^(v|tier|note)\./;
  // proof.measured / proof.detected değişkenden kurulur
  const DYNAMIC_PROOF = /^proof\.(measured|detected|recommended|conditional|unsuitable|not_measured)$/;
  // stat.strong / stat.sig / stat.ns değerden kurulur (verdict(p))
  const DYNAMIC_STAT = /^stat\.(strong|sig|ns)$/;
  // cons.def.* anahtarları stats.js'te verideki `constraint` kimliğinden kurulur
  // ("detectable_format:title" → "cons.def.detectable_format.title"), bu yüzden
  // kodda harfiyen geçmezler; kapsama aşağıdaki testte veriden doğrulanır.
  const DYNAMIC_CONS = /^cons\.def\./;
  const unused = Object.keys(dict)
    .filter(k => !k.startsWith('_'))
    .filter(k => !DYNAMIC.test(k) && !DYNAMIC_PROOF.test(k) && !DYNAMIC_STAT.test(k))
    .filter(k => !DYNAMIC_CONS.test(k))
    .filter(k => !all.includes(k));
  assert.deepStrictEqual(unused, [], 'kullanılmayan anahtar: ' + unused.join(', '));
});

test('i18n: dinamik ailelerin tüm üyeleri sözlükte var', () => {
  const dict = JSON.parse(fs.readFileSync(path.join(ROOT, 'i18n/strings.json'), 'utf8'));
  const S = require(path.join(ROOT, 'js/solver.js'));
  const need = [];
  // verdict ailesi
  ['recommended', 'conditional', 'unsuitable'].forEach(v => need.push('v.' + v));
  // confidence ailesi — solver'ın ürettiği değerler
  ['measured', 'partial', 'estimate', 'inferred', 'none'].forEach(c => need.push('tier.' + c));
  // panel.js'te doğrudan kullanılan ek
  need.push('tier.unknown');
  const missing = need.filter(k => !dict[k]);
  assert.deepStrictEqual(missing, [], 'dinamik anahtar eksik: ' + missing.join(', '));
  assert.ok(S.GOAL_CTX, 'solver yüklenemedi');
});

/* ---------- 1b. Kısıt tanımları + Wilson aralığı (tarayıcısız, Node) ---------- */
/* Ham yüzde tek başına bir şey söylemiyor: "detectable_format:title 6/10 geçti"
 * kullanıcıya o kısıtın NEYE baktığını ve 10 birimin neden karar verdirmediğini
 * anlatmıyordu. Her kısıt türünün iki dilli tanımı sözlükte olmak ZORUNDA. */
test('i18n: her kısıt türünün iki dilli tanımı sözlükte var', () => {
  const dict = JSON.parse(fs.readFileSync(path.join(ROOT, 'i18n/strings.json'), 'utf8'));
  const stats = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/statistics.json'), 'utf8'));
  const ids = [...new Set((stats.constraints || []).map(c => c.constraint))].sort();
  assert.ok(ids.length >= 24, `kısıt türü ${ids.length}, ≥24 olmalı`);

  const bad = [];
  for (const id of ids) {
    const key = 'cons.def.' + id.replace(/:/g, '.');
    const e = dict[key];
    if (!Array.isArray(e) || e.length !== 2) { bad.push(`${key}: tanım yok`); continue; }
    [[0, 'tr'], [1, 'en']].forEach(([i, lang]) => {
      const s = String(e[i] == null ? '' : e[i]).trim();
      if (!s) bad.push(`${key}: ${lang} boş`);
      else if (s.length < 40) bad.push(`${key}: ${lang} çok kısa (${s.length} karakter)`);
    });
  }
  assert.deepStrictEqual(bad, [], 'kısıt tanımı eksik/kısa:\n' + bad.join('\n'));
});

/* Küçük örneklem dürüst okunmalı: 6/10 için bant ~ %31–83. Sabit çıpa,
 * yardımcı sessizce değişirse (örn. normal yaklaşım) testi kırar. */
test('wilson95: %95 aralık, bilinen çıpa ve sıfır/tek başına durumlar', () => {
  const S = require(path.join(ROOT, 'js/stats.js'));
  const w = S.wilson95(6, 10);
  assert.ok(Math.abs(w.lo - 31.3) < 0.05, `lo ${w.lo}, 31.3 olmalı`);
  assert.ok(Math.abs(w.hi - 83.2) < 0.05, `hi ${w.hi}, 83.2 olmalı`);
  assert.strictEqual(S.wilson95(3, 0), null, 'n <= 0 için null dönmeli');
  assert.strictEqual(S.wilson95(0, 5).lo, 0, 'x=0 altta 0’ın altına inmemeli');
  assert.strictEqual(S.wilson95(5, 5).hi, 100, 'x=n üstte 100’ü geçmemeli');
});

/* ---------- 2. HTML yapısal sağlamlık ---------- */
test('HTML: her iç bağlantı bir kimliğe işaret ediyor', () => {
  const html = readIndex();
  const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]));
  const targets = [...html.matchAll(/href="#([^"]+)"/g)].map(m => m[1]).filter(Boolean);
  const broken = [...new Set(targets)].filter(t => !ids.has(t));
  assert.deepStrictEqual(broken, [], 'kırık çapa: ' + broken.join(', '));
});

test('HTML: tekil id — çift tanım yok', () => {
  const html = readIndex();
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]);
  const seen = new Set();
  const dup = [];
  for (const id of ids) {
    if (seen.has(id)) dup.push(id);
    seen.add(id);
  }
  assert.deepStrictEqual(dup, [], 'çift id: ' + dup.join(', '));
});

test('HTML: img etiketlerinde width/height var (CLS)', () => {
  const html = readIndex();
  const imgs = [...html.matchAll(/<img\b[^>]*>/g)].map(m => m[0]);
  const bad = imgs.filter(t => !/\bwidth=/.test(t) || !/\bheight=/.test(t));
  assert.deepStrictEqual(bad, [], 'boyutsuz img: ' + bad.join(' | '));
});

test('HTML: og:image ve twitter:card tanımlı', () => {
  const html = readIndex();
  assert.match(html, /property="og:image"/);
  assert.match(html, /name="twitter:card"/);
  assert.match(html, /rel="canonical"/);
  assert.match(html, /hreflang="en"/);
});

test('HTML: referans verilen tüm yerel varlıklar diskte var', () => {
  const html = readIndex();
  const refs = new Set();
  for (const m of html.matchAll(/(?:src|href)="([^"#:?]+\.(?:css|js|png|webp|json|svg))(?:\?[^"]*)?"/g)) refs.add(m[1]);
  const missing = [...refs].filter(r => !fs.existsSync(path.join(ROOT, r)));
  assert.deepStrictEqual(missing, [], 'eksik dosya: ' + missing.join(', '));
});

test('varlık bütçesi: toplam transfer 1.5 MB altında', () => {
  const html = readIndex();
  const files = new Set();
  for (const m of html.matchAll(/(?:src|href)="([^"#:?]+\.(?:css|js|png|webp|json))(?:\?[^"]*)?"/g)) files.add(m[1]);
  ['i18n/strings.json', 'data/gpu_catalog.json', 'data/model_catalog.json',
    'data/measured_runs.json'].forEach(f => files.add(f));

  let total = fs.statSync(path.join(ROOT, 'index.html')).size;
  const big = [];
  for (const f of files) {
    const p = path.join(ROOT, f);
    if (!fs.existsSync(p)) continue;
    const sz = fs.statSync(p).size;
    total += sz;
    if (sz > 300 * 1024) big.push(`${f}: ${(sz / 1024).toFixed(0)} KB`);
  }
  assert.deepStrictEqual(big, [], 'tek dosya 300 KB üstü: ' + big.join(', '));
  assert.ok(total < 1.5 * 1024 * 1024, `toplam ${(total / 1024).toFixed(0)} KB > 1536 KB`);
});

/* ---------- 3. Türkçe sızıntısı (EN sözlükte Türkçe karakter) ---------- */
/* Özel adlar istisna: İTÜ Çekirdek, TÜBİTAK, Türkçe — çevrilmez. */
const PROPER = /İTÜ Çekirdek|TÜBİTAK|Türkçe|Türkiye|Big Bang|Mükemmeliyet Mührü|BİGG/g;

test('i18n: EN sözlüğünde Türkçe karakter sızıntısı yok (özel adlar hariç)', () => {
  const dict = JSON.parse(fs.readFileSync(path.join(ROOT, 'i18n/strings.json'), 'utf8'));
  const trChars = /[çğıöşüÇĞİÖŞÜ]/;
  const bad = Object.keys(dict)
    .filter(k => !k.startsWith('_'))
    .filter(k => trChars.test(dict[k][1].replace(PROPER, '')));
  assert.deepStrictEqual(bad, [],
    'EN metninde Türkçe karakter var:\n' + bad.map(k => `${k}: ${dict[k][1]}`).join('\n'));
});

/* ---------- 3c. Araç garantileri: manifest ile çeviri aynı sayfada kalmalı ---------- */
test('araç garantileri: her maddenin iki dili var, EN metin manifestle birebir', () => {
  const dict = JSON.parse(fs.readFileSync(path.join(ROOT, 'i18n/strings.json'), 'utf8'));
  const guarantees = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'data/tool_manifest.json'), 'utf8')
  ).guarantees;
  const norm = s => String(s).replace(/\s+/g, ' ').trim();
  assert.ok(guarantees.length >= 5, `manifest'te yalnız ${guarantees.length} garanti var`);
  guarantees.forEach((g, i) => {
    const key = `dl.g${i + 1}`;
    const entry = dict[key];
    assert.ok(Array.isArray(entry), `${key} yok: araç TR sayfada İngilizce çizilir`);
    assert.ok(norm(entry[0]).length > 0 && norm(entry[1]).length > 0, `${key} boş`);
    assert.strictEqual(norm(entry[1]), norm(g), `${key} EN metni manifest'ten sapmış`);
    assert.notStrictEqual(norm(entry[0]), norm(entry[1]), `${key} Türkçeye çevrilmemiş`);
  });
  const translated = Object.keys(dict).filter(k => /^dl\.g\d+$/.test(k)).length;
  assert.strictEqual(translated, guarantees.length,
    `çevirili garanti ${translated}, manifest garantisi ${guarantees.length} — ikisi aynı anda değişmeli`);
});

/* ---------- 3b. Metrik rayı: sayılar veriden türemek zorunda ---------- */
function deriveTiles() {
  const measured = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/measured_runs.json'), 'utf8'));
  const stats = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/statistics.json'), 'utf8'));
  const models = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/model_catalog.json'), 'utf8')).models;
  const gpus = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/gpu_catalog.json'), 'utf8')).entries;
  const maxTasks = Math.max(...stats.runs.map(r => r.mc_n + r.if_n));
  return {
    deviceRuns: measured.length,          // ölçülmüş cihaz koşusu
    evalRuns: stats.runs.length,          // değerlendirme koşusu
    tasksPerRun: maxTasks,                // 531 biçim + 140 IFEval = 671
    heldout: stats.meta.heldout_per_run,  // veride yayınlanıyor; aşağıdaki çıtpa 120'ye kilitler
    pairs: stats.pairs.length,            // McNemar karşılaştırması
    models: models.length,                // SHA-256 pinli katalog modeli
    gpus: gpus.length                     // GPU profili
  };
}

test('metrik rayı: HTML varsayılanları data türeviyle birebir aynı (no-JS dürüstlüğü)', () => {
  const html = readIndex();
  const tiles = {};
  for (const m of html.matchAll(/data-metric="([a-zA-Z]+)">([^<]+)</g)) tiles[m[1]] = m[2].trim();
  const want = deriveTiles();
  for (const k of Object.keys(want)) {
    assert.ok(tiles[k] !== undefined, `tile yok: ${k}`);
    assert.strictEqual(Number(tiles[k]), want[k], `${k}: HTML varsayılanı ${tiles[k]} != data türevi ${want[k]}`);
  }
  assert.ok(want.tasksPerRun === 671 && want.heldout === 120,
    'çıtpa bozuldu: 671 görev / 120 held-out beklenir');
});

test('metrik rayı + mastad: DOM data türevini gösteriyor', async () => {
  const chrome = findChrome();
  if (!chrome) { console.log('[atlandi] tarayici yok'); return; }
  const puppeteer = require('puppeteer-core');
  const browser = await puppeteer.launch({
    executablePath: chrome, headless: 'new',
    args: ['--no-sandbox', '--disable-dev-shm-usage']
  });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push('pageerror: ' + e.message));
    await page.goto(`${BASE}/index.html?lang=tr`, { waitUntil: 'networkidle0', timeout: 30000 });
    await page.waitForFunction(() => window.LokumReadouts && window.LokumReadouts.values, { timeout: 15000 });
    const dom = await page.evaluate(() => {
      const tiles = {};
      document.querySelectorAll('[data-metric]').forEach(el => {
        tiles[el.getAttribute('data-metric')] = Number(el.textContent.trim());
      });
      const rows = [...document.querySelectorAll('.ledger-table tbody tr')].map(tr =>
        [...tr.children].map(td => td.textContent.trim()));
      return { tiles, rows, hasSvg: !!document.querySelector('#ledger-viz svg') };
    });
    const want = deriveTiles();
    for (const k of Object.keys(want)) {
      assert.strictEqual(dom.tiles[k], want[k], `${k}: DOM ${dom.tiles[k]} != data ${want[k]}`);
    }
    // mastad tablosu ham ölçümle birebir: run, kart, tepe MiB, hız
    const measured = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/measured_runs.json'), 'utf8'));
    assert.strictEqual(dom.rows.length, measured.length, 'mastad satır sayısı ölçümle aynı değil');
    for (const r of measured) {
      const row = dom.rows.find(x => x[0] === r.run_id);
      assert.ok(row, `satır yok: ${r.run_id}`);
      assert.strictEqual(row[1], r.device_id);
      assert.strictEqual(Number(row[3]), r.measured.peak_mib);
      assert.strictEqual(Number(row[4]), r.measured.gen_ts);
    }
    assert.ok(dom.hasSvg, 'mastad grafiği çizilmedi');
    assert.deepStrictEqual(errors, [], errors.join(' | '));
  } finally {
    await browser.close();
  }
});

/* ---------- 4. Çözücü: 84 kombinasyon (tarayıcısız, Node) ---------- */
test('bağlam butonları sonucu gerçekten değiştiriyor', () => {
  // Bu regresyon bir kez kaçtı: bindGroup "button[ctx]" arıyordu, HTML'de
  // attribute "data-ctx" idi. Butonlar tıklanıyor ama state.ctx hiç değişmiyordu.
  // 32K seçildiğinde KV belleği 4K'ya göre belirgin biçimde büyümeli.
  const S = require(path.join(ROOT, 'js/solver.js'));
  const models = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/model_catalog.json'), 'utf8')).models;
  const m = models.find(x => x.id === 'M1_Qwen2.5_1.5B');
  const dev = { vramGb: 12, bandwidthGbs: 360, displayActive: false };
  const k4 = S.budget(m, dev, { ctx: 4096, kvK: 'q8_0', kvV: 'q4_0' }).kvMiB;
  const k32 = S.budget(m, dev, { ctx: 32768, kvK: 'q8_0', kvV: 'q4_0' }).kvMiB;
  assert.ok(k32 > k4 * 5, `32K KV ${k32.toFixed(1)} MiB, 4K ${k4.toFixed(1)} MiB — neredeyse aynı`);
});

test('çözücü: 7 GPU × 4 amaç × 3 bağlam = 84 kombinasyon, NaN yok', () => {
  const S = require(path.join(ROOT, 'js/solver.js'));
  const gpu = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/gpu_catalog.json'), 'utf8'));
  const models = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/model_catalog.json'), 'utf8')).models;

  const picks = ['rtx3060_12', 'rtx4060', 'rtx4070', 'rtx4090', 'rtx2080', 'gtx1660', 'cpu_only'];
  const goals = Object.keys(S.GOAL_CTX);
  const ctxs = [4096, 8192, 16384];

  let checked = 0;
  for (const id of picks) {
    let dev;
    if (id === 'cpu_only') {
      dev = { id, vramGb: 0, bandwidthGbs: 51, unified: true, displayActive: false };
    } else {
      const e = gpu.entries.find(x => x.id === id);
      assert.ok(e, 'GPU katalogda yok: ' + id);
      dev = { id, vramGb: e.vram_gb, bandwidthGbs: e.bandwidth_gbs, unified: !!e.unified, displayActive: true };
    }
    for (const goal of goals) {
      for (const ctx of ctxs) {
        const res = S.solve(models, dev, { goal, ctx, priority: 'balanced' });
        const all = [...res.fits, ...res.misses, ...res.noData];
        assert.strictEqual(all.length, models.length, `${id}/${goal}/${ctx}: kayıp model`);
        for (const e of all) {
          if (e.budget) {
            for (const k of ['usableMiB', 'weightsMiB', 'kvMiB', 'peakMiB', 'headroomMiB', 'headroomFrac']) {
              assert.ok(Number.isFinite(e.budget[k]), `${id}/${goal}/${ctx}/${e.model.id}: ${k}`);
            }
            assert.ok(e.budget.kvMiB >= 0, 'negatif KV');
          }
          if (e.speed) assert.ok(e.speed.point > 0, 'hız ≤ 0');
        }
        checked++;
      }
    }
  }
  assert.strictEqual(checked, 84, `kombinasyon sayısı ${checked}`);
});

/* ---------- 4b. Marka sızıntısı ---------- */
/* Laboratuvarın held-out testinde kullandığı yerel derlemeler, kamuya açık sitede
 * ticari marka adıyla görünmemeli. Bir kez sızdı; test bunu kalıcı olarak kapatır.
 * Tam sözcük eşleşmesi kullanılır — "est-İMAT-e" gibi yanlış pozitif olmasın. */
const BRAND_DENY = /\b(heretic|decensored|uncensored|abliterated|defiant-fable|dark-roast)\b/i;
// Bu korumanın kendisi yasaklı sözcükleri içerir; taranmaz.
const GUARD_FILES = ['scripts/anonymize_lab_models.py', 'tests/site.test.js'];

test('yayınlanan dosyalarda istenmeyen model markası yok', () => {
  const dirs = ['data', 'i18n', 'js', 'scripts'];
  const files = fs.readdirSync(ROOT)
    .filter(f => /\.(html|css|js|json)$/.test(f))
    .concat(dirs.flatMap(d =>
      fs.readdirSync(path.join(ROOT, d))
        .filter(f => /\.(js|json|py|css)$/.test(f))
        .map(f => `${d}/${f}`)
    ))
    .filter(rel => !GUARD_FILES.includes(rel));

  const hits = [];
  for (const rel of files) {
    const full = path.join(ROOT, rel);
    if (!fs.existsSync(full)) continue;
    const m = fs.readFileSync(full, 'utf8').match(BRAND_DENY);
    if (m) hits.push(`${rel}: "${m[0]}"`);
  }
  assert.deepStrictEqual(hits, [],
    'Yayınlanan dosyada istenmeyen marka adı:\n' + hits.join('\n'));
});

test('lab modelleri sınıf adıyla sunulur, marka adıyla değil', () => {
  const doc = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/model_catalog.json'), 'utf8'));
  // Lab kayıtları M1_/M2_/M3_/M4_ biçiminde; "Mistral..." başka bir şey.
  const lab = doc.models.filter(m => /^M\d_/.test(m.id));
  assert.ok(lab.length >= 3, `lab kaydı az: ${lab.length}`);
  for (const m of lab) {
    assert.match(m.name, /\(lab\)$/, `${m.id}: ad "(lab)" ile bitmeli, gördüm: ${m.name}`);
    assert.match(m.file, /^lab-/, `${m.id}: dosya nötr olmalı, gördüm: ${m.file}`);
    assert.ok(m.sha256 && m.sha256.length === 64, `${m.id}: sha256 korunmalı`);
  }
});

/* ---------- 5. Tarayıcı testleri (varsa) ---------- */
function findChrome() {
  const cands = [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  ];
  return cands.find(p => fs.existsSync(p)) || null;
}

async function liveCheck() {
  const chrome = findChrome();
  if (!chrome) return { skipped: 'tarayıcı yok' };

  let browser;
  try {
    // puppeteer varsa kullan, yoksa CDP'yi elle sür
    const puppeteer = require('puppeteer-core');
    browser = await puppeteer.launch({
      executablePath: chrome, headless: 'new',
      args: ['--no-sandbox', '--disable-dev-shm-usage']
    });
  } catch (e) {
    // Snap/eksik bağımlılık vb. — tarayıcı testi atlanır, gerisi koşar.
    return { skipped: 'tarayıcı başlatılamadı: ' + String(e.message).slice(0, 120) };
  }

  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
    page.on('pageerror', e => errors.push('pageerror: ' + e.message));

    const results = {};
    for (const lang of LANGS) {
      await page.goto(`${BASE}/index.html?lang=${lang}`, { waitUntil: 'networkidle0', timeout: 30000 });

      // Headless'ta gerçek GPU yok; kartı elle seç ki panel yolu test edilsin.
      await page.waitForSelector('#gpu-select option[value="rtx3060_12"]', { timeout: 15000 });
      await page.select('#gpu-select', 'rtx3060_12');
      await page.waitForSelector('#results .mcard', { timeout: 15000 });

      // CPU-only regresyonu: vramGb = RAM varsayımı olur, panel "kart seçilmedi" DEMEMELİ
      await page.select('#gpu-select', 'cpu_only');
      await page.waitForSelector('#results .mcard', { timeout: 10000 });
      const cpuCards = await page.evaluate(() => document.querySelectorAll('#results .mcard').length);
      assert.ok(cpuCards > 0, 'CPU-only modunda sonuç kartı yok');

      // "Ölçülmüş" rozeti başka kartta çıkmamalı
      await page.select('#gpu-select', 'rtx4090');
      await page.waitForSelector('#results .mcard', { timeout: 10000 });
      const foreignMeasured = await page.evaluate(() => document.querySelectorAll('#results .tier--measured').length);
      assert.strictEqual(foreignMeasured, 0, 'RTX 4090\'da "Ölçülmüş" rozeti yanıltıcı');

      await page.select('#gpu-select', 'rtx3060_12');
      await page.waitForSelector('#results .mcard', { timeout: 10000 });

      results[lang] = await page.evaluate((lang) => {
        const i18n = window.__lokumI18n;
        const doc = document.documentElement;
        const nodes = [...document.querySelectorAll('body *')]
          .filter(el => !el.children.length && el.textContent.trim());
        const trChar = /[çğıöşüÇĞİÖŞÜ]/;
        // Sızıntı yalnız EN modunda ölçülür: TR modunda Türkçe beklenen davranıştır.
        const leaks = lang !== 'en' ? [] : nodes
          .filter(el => !el.closest('[data-i18n],[data-i18n-html],[data-i18n-attr],[data-i18n-title]'))
          .filter(el => trChar.test(el.textContent))
          .map(el => el.textContent.trim().slice(0, 60))
          .filter(t => !/^(Eren Can|LOKUM CORE)$/.test(t));
        return {
          lang: i18n ? i18n.lang : null,
          docLang: doc.lang,
          missing: i18n ? i18n.missing : ['i18n yok'],
          cards: document.querySelectorAll('#results .mcard').length,
          proofRows: document.querySelectorAll('#proof-body tr').length,
          deviceRows: document.querySelectorAll('#device-card .row').length,
          gpuOptions: document.querySelectorAll('#gpu-select option').length,
          leaks: [...new Set(leaks)].slice(0, 20),
          // JS ile çizilen araç bölümü: tablo başlıkları + manifest garantileri
          toolHeads: [...document.querySelectorAll('#download-slot th, #mirror-slot th')]
            .map(e => e.textContent.trim()).filter(Boolean),
          guarantees: [...document.querySelectorAll('#download-slot .risks li')]
            .map(e => e.textContent.replace(/\s+/g, ' ').trim()),
          title: document.title,
          // Her etiketli elemanın gerçekten çevrildiğini doğrula:
          // data-i18n ve data-i18n-html ikisi de ayrı seçici gerektirir.
          untranslated: [...document.querySelectorAll('[data-i18n],[data-i18n-html]')]
            .map(el => {
              const key = el.getAttribute('data-i18n') || el.getAttribute('data-i18n-html');
              return { key: key, text: el.textContent.replace(/\s+/g, ' ').trim().slice(0, 70) };
            })
        };
      }, lang);
    }

    // dil değiştirici
    await page.goto(`${BASE}/index.html?lang=tr`, { waitUntil: 'networkidle0' });
    await page.waitForSelector('#gpu-select option[value="rtx3060_12"]', { timeout: 15000 });
    await page.select('#gpu-select', 'rtx3060_12');
    await page.waitForSelector('#results .mcard', { timeout: 15000 });
    await page.click('.lang-switch button[data-lang="en"]');
    await page.waitForFunction(() => document.documentElement.lang === 'en', { timeout: 5000 });
    const afterSwitch = await page.evaluate(() => ({
      lang: document.documentElement.lang,
      navEngine: document.querySelector('a[href="#engine"]').textContent.trim()
    }));

    // Panel metinleri JS'ten üretilir; dil değişince yeniden çizilmeli.
    // Aksi halde EN'e geçince kart notları/rozetleri önceki dilde kalır.
    await page.goto(`${BASE}/index.html?lang=tr&t=` + Date.now(), { waitUntil: 'networkidle0' });
    await page.waitForSelector('#gpu-select option[value="rtx3060_12"]', { timeout: 15000 });
    await page.select('#gpu-select', 'rtx3060_12');
    await page.waitForSelector('#results .mcard', { timeout: 10000 });
    const notesTr = await page.evaluate(() =>
      [...document.querySelectorAll('#results .mcard .note')].map(n => n.textContent.trim()));
    await page.evaluate(() => document.querySelector('.lang-switch button[data-lang="en"]').click());
    await page.waitForFunction(() => document.documentElement.lang === 'en', { timeout: 5000 });
    const afterSwitchRender = await page.evaluate(() => ({
      notes: [...document.querySelectorAll('#results .mcard .note')].map(n => n.textContent.trim()),
      cards: document.querySelectorAll('#results .mcard').length,
      selected: document.getElementById('gpu-select').value,
      placeholder: document.querySelector('#gpu-select option').textContent,
      groups: [...document.querySelectorAll('#gpu-select optgroup')].map(g => g.label)
    }));
    assert.ok(notesTr.length > 0, 'not satırı yok — test anlamsız');
    assert.strictEqual(afterSwitchRender.cards, 15, 'dil değişince kart sayısı bozuldu');
    assert.strictEqual(afterSwitchRender.selected, 'rtx3060_12', 'dil değişince seçim kayboldu');
    assert.ok(/Select a card/i.test(afterSwitchRender.placeholder), 'yer tutucu seçenek çevrilmedi');
    assert.ok(afterSwitchRender.groups.includes('Server / workstation'), 'optgroup etiketi çevrilmedi');
    const stillTurkish = afterSwitchRender.notes.filter(n => /[çğıöşüÇĞİÖŞÜ]/.test(n.replace(/İTÜ Çekirdek/g, '')));
    assert.deepStrictEqual(stillTurkish, [], 'EN modunda kart notu Türkçe kaldı:\n' + stillTurkish.join('\n'));

    // ?lang= paylaşılan bir bağlantıdır; kayıtlı tercihi ezmeli.
    // Aksi halde Türkçe linki alan ziyaretçi, sitesi EN'de kalmışsa TR göremiyor.
    await page.evaluate(() => localStorage.setItem('lokum.lang', 'en'));
    await page.goto(`${BASE}/index.html?lang=tr&t=` + Date.now(), { waitUntil: 'networkidle0' });
    await page.waitForSelector('#gpu-select', { timeout: 10000 });
    const urlWins = await page.evaluate(() => document.documentElement.lang);
    assert.strictEqual(urlWins, 'tr', '?lang=tr kayıtlı tercihi (en) ezmedi');

    // hareket azaltma
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
    const motion = await page.evaluate(() => {
      const el = document.querySelector('.reveal') || document.body;
      return getComputedStyle(el).animationDuration;
    });

    // Lighthouse benzeri temel ölçüm
    const perf = await page.evaluate(() => {
      const nav = performance.getEntriesByType('navigation')[0];
      return { domMs: Math.round(nav ? nav.domContentLoadedEventEnd : 0) };
    });

    return { errors, results, afterSwitch, motion, perf };
  } finally {
    if (browser) await browser.close();
  }
}

test('tarayıcı: her iki dilde konsol hatası yok, i18n eksik yok, sızıntı yok', async () => {
  const live = await liveCheck();
  if (live.skipped) {
    console.log('[atlandı] ' + live.skipped + ' — puppeteer-core kurulu değil veya tarayıcı yok');
    return;
  }
  assert.deepStrictEqual(live.errors, [], 'tarayıcı hataları:\n' + live.errors.join('\n'));

  for (const lang of LANGS) {
    const r = live.results[lang];
    assert.strictEqual(r.lang, lang, `${lang}: aktif dil yanlış`);
    assert.strictEqual(r.docLang, lang, `${lang}: <html lang> yanlış`);
    assert.deepStrictEqual(r.missing, [], `${lang}: eksik anahtar`);
    // Sekme başlığı da dile uymalı; EN içerik TR başlıkla görünmemeli.
    assert.ok(r.title && r.title.length > 10, `${lang}: title boş`);
    if (lang === 'en') assert.ok(!/[çğıöşüÇĞİÖŞÜ]/.test(r.title.replace(/İTÜ Çekirdek|TÜBİTAK/g, '')),
      `en: sekme başlığı Türkçe kalmış -> ${r.title}`);
    assert.ok(r.cards > 0, `${lang}: sonuç kartı yok`);
    assert.strictEqual(r.proofRows, 10, `${lang}: kanıt satırı ${r.proofRows}, 10 olmalı`);
    assert.ok(r.gpuOptions > 20, `${lang}: GPU seçeneği az`);
    assert.deepStrictEqual(r.leaks, [], `${lang}: dil sızıntısı\n` + r.leaks.join('\n'));

    // download.js manifest'ten çiziyor: başlıklar ve garantiler de dile uymalı.
    const manGuarantees = JSON.parse(
      fs.readFileSync(path.join(ROOT, 'data/tool_manifest.json'), 'utf8')
    ).guarantees.map(s => s.replace(/\s+/g, ' ').trim());
    assert.strictEqual(r.guarantees.length, manGuarantees.length,
      `${lang}: garanti satırı ${r.guarantees.length}, manifest ${manGuarantees.length}`);
    if (lang === 'tr') {
      const english = r.guarantees.filter(t => manGuarantees.includes(t));
      assert.deepStrictEqual(english, [],
        `tr: araç garantileri İngilizce kalmış\n` + english.join('\n'));
    } else {
      const trHeads = r.toolHeads.filter(h => /^(boyut|dosya|lisans)$/i.test(h));
      assert.deepStrictEqual(trHeads, [], `en: tablo başlıkları Türkçe kalmış: ${trHeads.join(', ')}`);
    }

    // EN modunda hiçbir etiketli eleman TR metnini göstermemeli.
    // data-i18n-html ayrı seçici gerektirdiği için bu kontrol şart.
    if (lang === 'en') {
      const dict = JSON.parse(fs.readFileSync(path.join(ROOT, 'i18n/strings.json'), 'utf8'));
      const norm = s => String(s).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      const stuck = [];
      for (const u of r.untranslated) {
        const entry = dict[u.key];
        if (!entry) continue;
        const tr = norm(entry[0]);
        const en = norm(entry[1]);
        if (u.text === tr && tr !== en) stuck.push(`${u.key}: "${u.text}"`);
      }
      assert.deepStrictEqual(stuck, [],
        'EN modunda çevrilmemiş eleman:\n' + stuck.join('\n'));
    }
  }

  assert.strictEqual(live.afterSwitch.lang, 'en', 'dil değiştirici çalışmıyor');
  // Tarayıcı .001ms'yi 1e-06s olarak normalleştirir; eşik: 1ms altı
  const dur = parseFloat(live.motion);
  const nearZero = live.motion.includes('ms') ? dur < 1 : dur < 0.001;
  assert.ok(nearZero, 'reduced-motion uygulanmıyor: ' + live.motion);
  console.log('[canlı] DOM hazır:', live.perf.domMs, 'ms');
});

test('tarayıcı: kanıt kartındaki birden çok GPU panelde ayrı ölçüm satırı olur', async () => {
  const chrome = findChrome();
  if (!chrome) { console.log('[atlandı] tarayıcı yok'); return; }
  const puppeteer = require('puppeteer-core');
  const browser = await puppeteer.launch({
    executablePath: chrome, headless: 'new',
    args: ['--no-sandbox', '--disable-dev-shm-usage']
  });
  try {
    for (const lang of LANGS) {
      const page = await browser.newPage();
      const errors = [];
      page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
      page.on('pageerror', e => errors.push('pageerror: ' + e.message));
      await page.goto(`${BASE}/index.html?lang=${lang}`, { waitUntil: 'networkidle0', timeout: 30000 });
      await page.waitForSelector('#gpu-select option[value="rtx3060_12"]', { timeout: 15000 });

      const accepted = await page.evaluate(() => {
        if (!window.LokumProofSlot) return 'proof-slot yok';
        window.LokumProofSlot.accept({
          schema: 'lokum.proofcard/1', card_id: 'testcard0001',
          created_at: new Date().toISOString(),
          device: {
            os: 'windows', arch: 'amd64', gpus: [
              { index: 0, name: 'NVIDIA GeForce RTX 3060', vram_total_mib: 12288, source: 'nvidia-smi' },
              { index: 1, name: 'NVIDIA GeForce RTX 2080', vram_total_mib: 8192, source: 'nvidia-smi' }
            ]
          },
          verdict: 'recommended', confidence: 'measured',
          measured: { load_s: 1.2, gen_tokens_per_sec: 24.5, peak_vram_mib: 11000 }
        }, 'test');
        return 'gönderildi';
      });
      assert.strictEqual(accepted, 'gönderildi');

      await page.waitForFunction(
        () => window.LokumPanel && window.LokumPanel.state.measuredDevices &&
          window.LokumPanel.state.measuredDevices.length === 2,
        { timeout: 15000 }
      );

      const out = await page.evaluate(() => {
        const el = document.getElementById('device-card');
        return {
          text: el.textContent.replace(/\s+/g, ' '),
          measuredRows: [...el.querySelectorAll('.row')]
            .filter(r => r.querySelector('.tier--measured') && /RTX/.test(r.textContent)).length
        };
      });
      assert.ok(/RTX 3060/.test(out.text), `${lang}: 3060 panelde yok`);
      assert.ok(/RTX 2080/.test(out.text), `${lang}: 2080 panelde yok`);
      assert.ok(out.measuredRows >= 2, `${lang}: ölçüm satırı ${out.measuredRows}, ≥2 olmalı`);
      assert.ok(!/20\s*GB/.test(out.text), `${lang}: VRAM toplamları birleştirilmiş (20 GB iddiası)`);
      // Seçili kart insanca okunmalı: ham katalog kimliği arayüze sızmamalı
      assert.ok(!/rtx3060_12/.test(out.text), `${lang}: ham katalog kimliği görünüyor`);

      const note = await page.evaluate(() => {
        const n = document.getElementById('multi-gpu-note');
        return n ? { exists: true, hidden: n.hidden, len: n.textContent.trim().length } : { exists: false };
      });
      assert.ok(note.exists, `${lang}: tek-GPU sınır notu yok`);
      assert.ok(!note.hidden && note.len > 20, `${lang}: sınır notu görünür değil`);

      assert.deepStrictEqual(errors, [], `${lang}: konsol hatası\n` + errors.join('\n'));
      await page.close();
    }
  } finally {
    await browser.close();
  }
});

test('tarayıcı: istatistik satırlarında açılır TR/EN açıklama var', async () => {
  const chrome = findChrome();
  if (!chrome) { console.log('[atlandı] tarayıcı yok'); return; }
  const puppeteer = require('puppeteer-core');
  const browser = await puppeteer.launch({
    executablePath: chrome, headless: 'new',
    args: ['--no-sandbox', '--disable-dev-shm-usage']
  });
  try {
    for (const lang of LANGS) {
      const page = await browser.newPage();
      const errors = [];
      page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
      page.on('pageerror', e => errors.push('pageerror: ' + e.message));
      await page.goto(`${BASE}/index.html?lang=${lang}`, { waitUntil: 'networkidle0', timeout: 30000 });

      await page.waitForSelector('#stat-runs .stat-toggle', { timeout: 15000 });
      const counts = await page.evaluate(() => ({
        runs: document.querySelectorAll('#stat-runs .stat-toggle').length,
        pairs: document.querySelectorAll('#stat-pairs .stat-toggle').length,
        cons: document.querySelectorAll('#stat-cons .stat-toggle').length
      }));
      assert.ok(counts.runs >= 8, `${lang}: runs açıklama düğmesi ${counts.runs}, ≥8 olmalı`);
      assert.ok(counts.pairs >= 12, `${lang}: pairs açıklama düğmesi ${counts.pairs}, ≥12 olmalı`);
      assert.ok(counts.cons >= 8, `${lang}: kısıt açıklama düğmesi ${counts.cons}, ≥8 olmalı`);

      await page.click('#stat-runs .stat-toggle');
      const st = await page.evaluate(() => {
        const btn = document.querySelector('#stat-runs .stat-toggle');
        const d = document.querySelector('#stat-runs .stat-explain');
        return {
          expanded: btn.getAttribute('aria-expanded') === 'true',
          hidden: d ? d.hidden : true,
          len: d ? d.textContent.trim().length : 0
        };
      });
      assert.ok(st.expanded, `${lang}: aria-expanded açılmadı`);
      assert.ok(!st.hidden, `${lang}: açıklama paneli görünür olmadı`);
      assert.ok(st.len > 40, `${lang}: açıklama metni çok kısa (${st.len})`);

      if (lang === 'en') {
        const en = await page.$eval('#stat-runs .stat-explain', el => el.textContent);
        assert.ok(!/[çğıöşüÇĞİÖŞÜ]/.test(en), 'en: açıklamada Türkçe sızıntı');
      }

      // Kısıt satırı açıklaması şablonun ham hali OLAMAZ: kısıtın neyi denetlediği
      // ve aralık iki dilde de görünmeli (tautoloji regresyonu buradan yakalanır).
      const dict = JSON.parse(fs.readFileSync(path.join(ROOT, 'i18n/strings.json'), 'utf8'));
      const li = lang === 'en' ? 1 : 0;
      const consRow = await page.evaluate(() => {
        const row = document.querySelector('#stat-cons tbody tr:not(.stat-detail-row)');
        const btn = row && row.querySelector('.stat-toggle');
        if (!btn) return null;
        btn.click();
        const detail = row.nextElementSibling;
        const box = detail && detail.querySelector('.stat-explain');
        return {
          name: row.querySelector('td').textContent.trim(),
          expanded: btn.getAttribute('aria-expanded') === 'true',
          hidden: box ? box.hidden : true,
          text: box ? box.textContent.trim() : ''
        };
      });
      assert.ok(consRow, `${lang}: kısıt tablosu çizilmedi`);
      assert.ok(consRow.expanded && !consRow.hidden, `${lang}: kısıt açıklaması açılmadı`);
      const defKey = 'cons.def.' + consRow.name.replace(/:/g, '.');
      assert.ok(dict[defKey], `${lang}: ${defKey} sözlükte yok`);
      assert.ok(consRow.text.includes(dict[defKey][li]),
        `${lang}: ${defKey} tanımı açıklamada yok: ${consRow.text}`);
      assert.notStrictEqual(consRow.text, dict['stat.exp.cons'][li],
        `${lang}: açıklama şablonun ham hali olarak kaldı`);
      // Tanımlar kendi içinde { … } barındırabiliyor; yalnız bilinen alanlar çözülmemiş olmasın.
      assert.ok(!/\{(def|pass|total|pct|lo|hi|c)\}/.test(consRow.text),
        `${lang}: çözülmemiş yer tutucu kaldı: ${consRow.text}`);
      assert.ok(consRow.text.includes('[') && /\[[\d.]+,\s*[\d.]+\]/.test(consRow.text),
        `${lang}: Wilson aralığı açıklamada yok: ${consRow.text}`);
      assert.ok(/\d+\/\d+/.test(consRow.text),
        `${lang}: geçen/toplam birim sayısı açıklamada yok: ${consRow.text}`);
      if (lang === 'en') {
        assert.ok(!/[çğıöşüÇĞİÖŞÜ]/.test(consRow.text), 'en: kısıt açıklamasında Türkçe sızıntı');
      }
      assert.deepStrictEqual(errors, [], `${lang}: konsol hatası\n` + errors.join('\n'));
      await page.close();
    }
  } finally {
    await browser.close();
  }
});

test('probe kodlari: uretilen her kodun iki dilde karsiligi var', () => {
  const probe = fs.readFileSync(path.join(ROOT, 'js/browser-probe.js'), 'utf8');
  const ui = fs.readFileSync(path.join(ROOT, 'js/probe-ui.js'), 'utf8');
  const dict = JSON.parse(fs.readFileSync(path.join(ROOT, 'i18n/strings.json'), 'utf8'));

  const codes = new Set();
  for (const m of probe.matchAll(/'((?:m|r|b|n|err)-[a-z-]+)'/g)) codes.add(m[1]);
  assert.ok(codes.size >= 8, `beklenenden az kod bulundu: ${codes.size}`);

  const map = {};
  const body = ui.slice(ui.indexOf('PROBE_CODES'), ui.indexOf('function probeText'));
  for (const m of body.matchAll(/'([^']+)':\s*'(probe\.[A-Za-z]+)'/g)) map[m[1]] = m[2];

  const unmapped = [...codes].filter(c => !map[c]);
  assert.deepStrictEqual(unmapped, [],
    'cevirisiz kod: ' + unmapped.join(', ') + ' (probe-ui.js PROBE_CODES + iki dil gerekli)');
  const orphans = Object.keys(map).filter(c => !codes.has(c));
  assert.deepStrictEqual(orphans, [], 'kodu olmayan ceviri birakilmis: ' + orphans.join(', '));
  for (const [code, key] of Object.entries(map)) {
    const e = dict[key];
    assert.ok(Array.isArray(e), `${code} -> ${key} sozlukte yok`);
    assert.ok(String(e[0]).trim() && String(e[1]).trim(), `${key} bos birakilmis`);
  }
});

/* Aksansız yazılmış Türkçe kelimeler: doğru yazımda bu harf dizileri geçmez
 * (ölç-, genişlik, düğme, hiçbir, yöntem, kıyasla, çekirdek…). Test hem TR
 * sözlüğünü hem de tarayıcı çıktısını bunlara karşı tarıyor; Türkçe karakter
 * taraması ASCII'ye düşmüş metni göremiyor çünkü. */
const ASCII_TR = ['olc', 'genislik', 'dugme', 'hicbir', 'yontem', 'kiyasla',
  'cekirdek', 'erisimi', 'kopyasi', 'gecis', 'yapilandirma',
  'yuklenemedi', 'camtavan', 'islemci', 'surucu', 'kosu', 'uyarli'];

function asciiTrHits(text) {
  return ASCII_TR.filter(w => new RegExp(`(^|[^a-z])${w}`, 'i').test(String(text || '')));
}

test('i18n: TR sözlüğünde aksansız Türkçe kelime yok', () => {
  const dict = JSON.parse(fs.readFileSync(path.join(ROOT, 'i18n/strings.json'), 'utf8'));
  const bad = [];
  for (const k of Object.keys(dict)) {
    if (k.startsWith('_')) continue;
    const hits = asciiTrHits(dict[k][0]);
    if (hits.length) bad.push(`${k} [${hits.join(',')}]: ${String(dict[k][0]).slice(0, 70)}`);
  }
  assert.deepStrictEqual(bad, [], 'TR metinlerinde aksansız Türkçe:\n' + bad.join('\n'));
});

/* ---------- 6. Tarayici olcum probu ---------- */
/* Panelin isi netlesmedi: kullaniciya "tahmin mi, olcum mu?" sorusunu tek
 * bakista cevaplayan bir sey gerekiyordu. Probe, ziyaretçinin kendi cihazindan
 * GERCEK bir sayi cikarir; ama o sayi llama.cpp OLCUM satirlariyla karisamaz.
 * Asagidaki testler hem sayinin uretildigini hem de karismadigini sabitler. */
test('probe: saf yardimcilar (median, GB/s, motor secimi, tampon boyutu)', () => {
  const P = require(path.join(ROOT, 'js/browser-probe.js'));
  assert.strictEqual(P.median([5, 1, 3]), 3);
  assert.strictEqual(P.median([4, 1, 2, 3]), 2.5);
  assert.strictEqual(P.median([]), null);
  assert.strictEqual(P.median([NaN, 2, Infinity]), 2);
  // 64 MiB = 67108864 B = 0.0671 GB; 100 ms'de -> 0.0671 / 0.1 = 0.67108864 GB/s
  assert.ok(Math.abs(P.toGbps(67108864, 100) - 0.67108864) < 1e-8, 'toGbps ondalik birim');
  // 1 GiB/s = 1073741824 B/s -> 1024 MiB'lik kopya 1000 ms'de 1.0737 GB/s
  assert.ok(Math.abs(P.toGbps(1073741824, 1000) - 1.073741824) < 1e-9, 'bayt/s -> GB/s');
  assert.strictEqual(P.toGbps(100, 0), null, 'sifir sure = null');
  assert.strictEqual(P.toGbps(null, 5), null);

  assert.strictEqual(P.chooseEngine({ isSecureContext: true, gpu: { requestAdapter() {} } }), 'webgpu');
  assert.strictEqual(P.chooseEngine({ isSecureContext: true, gpu: {}, canvases: { webgl2: true } }), 'webgl2');
  assert.strictEqual(P.chooseEngine({ isSecureContext: true, canvases: { webgl2: false }, hasFloatArray: true }), 'cpu');
  assert.strictEqual(P.chooseEngine({ isSecureContext: false, gpu: { requestAdapter() {} } }), 'none',
    'guvensiz baglamda GPU kullanilmamali');
  assert.strictEqual(P.chooseEngine(null), 'none');

  assert.strictEqual(P.pickBufferMiB({ deviceMemory: 8 }, 64), 32);
  assert.strictEqual(P.pickBufferMiB({ deviceMemory: 2 }, 64), 8, 'kucuk cihazda taban 8 MiB');
  assert.strictEqual(P.pickBufferMiB({}, 64), 32, 'deviceMemory yoksa varsayilan 32 MiB');
  assert.strictEqual(P.pickBufferMiB({ deviceMemory: 32 }, 64), 64, 'ust tavan asilmamali');
});

test('probe: olcum raporu motor/uyarli alanlarini tasir (sahte ortamda calisir)', async () => {
  const P = require(path.join(ROOT, 'js/browser-probe.js'));
  // Node'da navigator/document yok -> olcum yapilmali ama patlamamali.
  const r = await P.run({ doc: null });
  assert.ok(r && typeof r === 'object', 'rapor donmedi');
  assert.strictEqual(typeof r.measured, 'boolean');
  if (!r.measured) {
    assert.ok(Array.isArray(r.attempts) && r.attempts.length, 'olcum yoksa neden listelenmeli');
    assert.ok(r.notes.length >= 0);
  }
  assert.ok('env' in r && 'durationMs' in r, 'cevresel tanilama eksik');
});

test('tarayici: ilk tiklamada model/motor bayti iniyor (dis CDN korumasi)', async () => {
  const chrome = findChrome();
  if (!chrome) { console.log('[atlandi] tarayici yok'); return; }
  const puppeteer = require('puppeteer-core');
  const browser = await puppeteer.launch({
    executablePath: chrome, headless: 'new',
    args: ['--no-sandbox', '--disable-dev-shm-usage']
  });
  try {
    const page = await browser.newPage();
    const heavy = [];
    page.on('request', (req) => {
      let u;
      try { u = new URL(req.url()); } catch (e) { return; }
      if (u.protocol !== 'https:' && u.protocol !== 'http:') return;
      // Govde hakki: model agirligi / inference motoru / genel CDN. Yazı tipleri
      // de kendi sunucumuzda oldugu icin artik HICBIR dis origin kabul edilmiyor;
      // site acilirken ucuncu tarafa tek istek gitmemesi iddianin kendisidir.
      const ALLOWED = [new URL(BASE).origin];
      if (!ALLOWED.includes(u.origin)) heavy.push(`${u.origin}${u.pathname.slice(0, 60)}`);
    });
    await page.goto(`${BASE}/index.html?lang=tr`, { waitUntil: 'networkidle0', timeout: 30000 });
    await page.waitForSelector('#probe-btn', { timeout: 15000 });
    assert.deepStrictEqual([...new Set(heavy)], [],
      'sayfa yuklenirken model/motor bayti geldi: ' + [...new Set(heavy)].join(', '));

    // Ayni koruma probe sonrasi: probe 0 bayt indirmeli (model yok, sunucu yok).
    const before = heavy.length;
    await page.click('#probe-btn');
    await page.waitForFunction(
      () => {
        const o = document.querySelector('#probe-out');
        return o && (o.querySelector('.probe-num') || o.querySelector('.empty'));
      },
      { timeout: 60000, polling: 500 }
    );
    assert.strictEqual(heavy.length, before, 'probe sirasinda dis kaynaktan bir sey indirildi');
  } finally {
    await browser.close();
  }
});

test('tarayici: probe sayilabilir sonuc uretir ve OLCUM rozetine bürünmez', async () => {
  const chrome = findChrome();
  if (!chrome) { console.log('[atlandi] tarayici yok'); return; }
  const puppeteer = require('puppeteer-core');
  const browser = await puppeteer.launch({
    executablePath: chrome, headless: 'new',
    args: ['--no-sandbox', '--disable-dev-shm-usage']
  });
  try {
    for (const lang of LANGS) {
      const page = await browser.newPage();
      const errors = [];
      page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
      page.on('pageerror', e => errors.push('pageerror: ' + e.message));
      await page.goto(`${BASE}/index.html?lang=${lang}`, { waitUntil: 'networkidle0', timeout: 30000 });
      await page.waitForSelector('#probe-btn', { timeout: 15000 });

      await page.click('#probe-btn');
      await page.waitForFunction(
        () => {
          const o = document.querySelector('#probe-out');
          return o && (o.querySelector('.probe-num') || o.querySelector('.empty'));
        },
        { timeout: 60000, polling: 500 }
      );

      const out = await page.evaluate(() => {
        const o = document.querySelector('#probe-out');
        return {
          html: o.innerHTML,
          text: o.textContent,
          measuredBadge: o.querySelectorAll('.tier--measured').length,
          num: (o.querySelector('.probe-num b') || {}).textContent || '',
          status: document.querySelector('#probe-status').textContent.trim()
        };
      });
      assert.ok(out.status.length > 5, `${lang}: durum satiri bos kaldi`);
      // Rozet disiplini: tarayici sayisi ASLA OLCUM (llama.cpp) rozetiyle cikmaz.
      assert.strictEqual(out.measuredBadge, 0, `${lang}: tarayici sonucu OLCUM rozetiyle cikti`);
      if (/GB\/s/.test(out.text)) {
        assert.ok(Number(out.num.replace(',', '.')) > 0, `${lang}: GB/s sayisi pozitif olmali (${out.num})`);
        assert.ok(/motor|engine|Motor/i.test(out.text), `${lang}: hangi motorun olctugu yazmali`);
        if (lang === 'en') assert.ok(!/[çğıöşüÇĞİÖŞÜ]/.test(out.text), `${lang}: EN cikisinda Turkce karakter`);
        // Motor/yontem satiri dile uymali: kodlar cevrilmezse aksansiz Turkce kalir.
        const ascii = asciiTrHits(out.text);
        assert.deepStrictEqual(ascii, [], `${lang}: probe ciktilari cevrilmemis (aksansiz Turkce: ${ascii.join(',')})`);
      } else {
        assert.ok(out.text.length > 30, `${lang}: olcum basarisizsa aciklama yazilmali`);
      }
      assert.deepStrictEqual(errors, [], `${lang}: probe sonrasi konsol hatasi:\n` + errors.join('\n'));
      await page.close();
    }
  } finally {
    await browser.close();
  }
});

test('tarayici: laboratuvar referansi her cihazda calisir ve "senin cihazun degil" der', async () => {
  const chrome = findChrome();
  if (!chrome) { console.log('[atlandi] tarayici yok'); return; }
  const puppeteer = require('puppeteer-core');
  const browser = await puppeteer.launch({
    executablePath: chrome, headless: 'new',
    args: ['--no-sandbox', '--disable-dev-shm-usage']
  });
  try {
    for (const lang of LANGS) {
      const page = await browser.newPage();
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      await page.goto(`${BASE}/index.html?lang=${lang}`, { waitUntil: 'networkidle0', timeout: 30000 });
      await page.waitForFunction(
        () => document.querySelectorAll('#ref-select option').length > 0,
        { timeout: 15000 }
      );
      const n = await page.evaluate(() => document.querySelectorAll('#ref-select option').length);
      assert.ok(n >= 5, `${lang}: referans kosum sayisi ${n}, >=5 olmali`);

      const out = await page.evaluate(() => document.querySelector('#ref-out').textContent);
      assert.ok(/tok\/s/.test(out), `${lang}: referansta olculmus tok/s yok`);
      const dict = JSON.parse(fs.readFileSync(path.join(ROOT, 'i18n/strings.json'), 'utf8'));
      const li = lang === 'en' ? 1 : 0;
      assert.ok(out.includes(dict['ref.notYours'][li]), `${lang}: uyari satiri eksik`);
      if (lang === 'en') assert.ok(!/[çğıöşüÇĞİÖŞÜ]/.test(out), 'EN referans metninde Turkce karakter');
      assert.deepStrictEqual(errors, [], `${lang}: sayfa hatasi: ` + errors.join('; '));
      await page.close();
    }
  } finally {
    await browser.close();
  }
});

/* Yayinlanan verilerde laboratuvar makinesinin izi kalmamali: model_path
 * D:\lokum-models\... gibi yerel yollar tasirdi. Politika: sha256 ve sayilar
 * kalir, makine yolu kaldir. */
test('yayinlanan verilerde yerel dosya yolu yok', () => {
  const files = fs.readdirSync(path.join(ROOT, 'data')).filter(f => f.endsWith('.json'));
  const bad = [];
  for (const f of files) {
    // URL'ler ("https://...") sürücü harfi gibi görünebilir; once onlari cikar.
    const raw = fs.readFileSync(path.join(ROOT, 'data', f), 'utf8')
      .replace(/https?:\/\/\S+/g, 'URL');
    if (/[A-Za-z]:[\\/]/.test(raw)) bad.push(f + ': sürücü yolu');
    if (/lokum-models/.test(raw)) bad.push(f + ': laboratuvar klasörü');
    if (/\/home\/|\/Users\/|[A-Za-z]:\\Users/.test(raw)) bad.push(f + ': kullanıcı ev dizini');
  }
  assert.deepStrictEqual(bad, [], 'yayınlanan veride makine izi: ' + bad.join(', '));
});

/* ---------- 7. Bellek tahmininin gercek hatasi (iddia -> olcum) ---------- */
/* solver.js'in baslik yorumu bir ara "10 olcumun tamamina birebir oturur" diyordu.
 * KV_MEASURED_FACTOR eklendikten sonra bu yanlisti: tahmin tepeyi kucuk bir marjla
 * asiyor. Bu test, yorumdaki ±26 MiB iddiasini veriye baglar; biri faktoru
 * sessizce degistirirse ya da formel bozulursa buradan kirilir. */
test('butce: tepe bellek tahmini 10/10 kosumda <=32 MiB ve buyuk olcude tutucu', () => {
  const S = require(path.join(ROOT, 'js/solver.js'));
  const runs = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/measured_runs.json'), 'utf8'));
  assert.ok(runs.length >= 10, `olcumlu kosum sayisi ${runs.length}, >=10 olmali`);

  const diffs = [];
  for (const r of runs) {
    const model = Object.assign({}, r.model, { quant_bits: 4.83 });
    const device = {
      vramGb: r.device.vramGb,
      bandwidthGbs: r.device.bandwidthGbs,
      unified: r.device.unified,
      displayActive: r.device.displayActive
    };
    const b = S.budget(model, device, { ctx: r.cfg.ctx, kvK: r.cfg.kvK, kvV: r.cfg.kvV });
    const pred = b.peak_mib != null ? b.peak_mib : b.peakMiB;
    assert.ok(Number.isFinite(pred), `${r.run_id}: tepe bellek tahmini uretilmedi`);
    diffs.push({ id: r.run_id, d: pred - r.measured.peak_mib });
  }
  const worst = Math.max(...diffs.map(x => Math.abs(x.d)));
  assert.ok(worst <= 32, `en kotu hata ${worst.toFixed(2)} MiB, <=32 MiB olmali: ` +
    diffs.map(x => `${x.id}:${x.d.toFixed(1)}`).join(' '));
  // Oran olarak da soylenebilir: en kotu hata tepe payinin %1'inden az.
  const worstRel = Math.max(...diffs.map((x, i) => Math.abs(x.d) / runs[i].measured.peak_mib));
  assert.ok(worstRel < 0.01, `goreli hata %1'i asti: ${(worstRel * 100).toFixed(2)}%`);
  const conservative = diffs.filter(x => x.d > 0).length;
  assert.ok(conservative >= 8,
    `tahmin gercek tepeyi en az 8/10 durumda asmali (tutucu), gördüm ${conservative}`);
});


/* ---------- 9. Sunum (sunum.html) ---------- */
/* Sunum, siteden ayri bir dosya ama ayni iddiayi tasiyor: olcmeden konusmuyoruz.
 * Bu yuzden yuklenirken disari tek istek atmamali, konsolda hata birakmamali
 * ve telefon genisliginde yatay tasma yapmamali. */
test('sunum: dis istek yok, konsol temiz, yatay tasma yok, nav calisiyor', async () => {
  const chrome = findChrome();
  if (!chrome) { console.log('[atlandi] tarayici yok'); return; }
  const puppeteer = require('puppeteer-core');
  const browser = await puppeteer.launch({
    executablePath: chrome, headless: 'new',
    args: ['--no-sandbox', '--disable-dev-shm-usage']
  });
  try {
    const external = [];
    const errors = [];
    for (const vp of [{ width: 390, height: 844 }, { width: 834, height: 1112 }, { width: 1440, height: 900 }]) {
      const page = await browser.newPage();
      await page.setViewport(vp);
      page.on('request', (req) => {
        let u;
        try { u = new URL(req.url()); } catch (e) { return; }
        if (u.protocol !== 'https:' && u.protocol !== 'http:') return;
        if (u.origin !== new URL(BASE).origin) external.push(`${u.origin}${u.pathname.slice(0, 50)}`);
      });
      page.on('console', m => { if (m.type() === 'error') errors.push(`${vp.width}px console: ` + m.text()); });
      page.on('pageerror', e => errors.push(`${vp.width}px pageerror: ` + e.message));

      await page.goto(`${BASE}/sunum.html`, { waitUntil: 'networkidle0', timeout: 30000 });
      const count = await page.$$eval('.slide', els => els.length);
      assert.ok(count >= 10, `slayt sayisi ${count}`);

      // Her slaydi sirayla aktif edip yatay tasmasini kontrol et.
      for (let i = 0; i < count; i++) {
        await page.evaluate((n) => {
          const slides = [...document.querySelectorAll('.slide')];
          slides.forEach((s, k) => s.classList.toggle('is-active', k === n));
        }, i);
        const over = await page.evaluate(() => {
          const a = document.querySelector('.slide.is-active');
          return { w: a.scrollWidth - a.clientWidth, title: a.getAttribute('data-title') };
        });
        assert.ok(over.w <= 1, `${vp.width}px / ${over.title}: yatasi tasma ${over.w}px`);
      }

      // Klavye + hash derin baglantisi.
      await page.goto(`${BASE}/sunum.html#5`, { waitUntil: 'networkidle0', timeout: 30000 });
      await page.keyboard.press('ArrowRight');
      const idx = await page.evaluate(() =>
        [...document.querySelectorAll('.slide')].findIndex(s => s.classList.contains('is-active')));
      assert.strictEqual(idx, 5, 'hash #5 + ok -> 6. slayt bekleniyordu');
      const dots = await page.$$eval('.dot', els => els.length);
      assert.strictEqual(dots, count, 'nokta sayisi slayt sayisina esit olmali');
      await page.close();
    }
    assert.deepStrictEqual([...new Set(external)], [],
      'sunum disarinin bir yerinden bir sey cekti: ' + [...new Set(external)].join(', '));
    assert.deepStrictEqual(errors, [], 'sunumda konsol hatasi: ' + errors.join(' | '));
  } finally {
    await browser.close();
  }
});

test('sunum: fontlar kendi sunucumuzdan, iddia ile kod ayni sey soyluyor', () => {
  const css = fs.readFileSync(path.join(ROOT, 'styles.css'), 'utf8');
  assert.ok(!/fonts\.(googleapis|gstatic)\.com/.test(css),
    'styles.css hâlâ Google Fonts çekiyor; "üçüncü tarafa sıfır istek" iddiası yalan olur');
  assert.ok(/assets\/fonts\/fonts\.css/.test(css), 'kendi kendimize sunduğumuz font katmanı bağlı değil');

  const faces = fs.readFileSync(path.join(ROOT, 'assets', 'fonts', 'fonts.css'), 'utf8');
  const files = [...faces.matchAll(/url\('([^']+\.woff2)'\)/g)].map(m => m[1]);
  assert.ok(files.length >= 4, `@font-face sayisi ${files.length}`);
  for (const f of files) {
    const p = path.join(ROOT, 'assets', 'fonts', f);
    assert.ok(fs.existsSync(p), `font dosyasi eksik: ${f}`);
    assert.ok(fs.readFileSync(p).subarray(0, 4).toString('latin1') === 'wOF2',
      `${f} gercek bir woff2 degil`);
  }
  // Turkce glyphs latin-ext kümesinde; o olmadan İ/ş/g system fonta duser.
  assert.ok(/latin-ext/.test(faces), 'latin-ext kumesi yok — Türkçe karakterler kirilir');
  assert.ok(fs.existsSync(path.join(ROOT, 'assets', 'fonts', 'LICENSE')),
    'OFL lisansi fontlarla birlikte gelmeli');
});

test('sunum: rakamlar yayindaki veri dosyalariyla ayni', () => {
  const deck = fs.readFileSync(path.join(ROOT, 'sunum.html'), 'utf8');
  const runs = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/measured_runs.json'), 'utf8'));
  const st = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/statistics.json'), 'utf8'));

  const band = (id) => {
    const v = runs.filter(r => r.device_id === id).map(r => r.measured.gen_ts);
    return [Math.min(...v), Math.max(...v)];
  };
  const [lo30, hi30] = band('RTX_3060');
  const [lo20, hi20] = band('RTX_2080');
  assert.ok(deck.includes('121–153') && lo30 === 121.1 && hi30 === 153.4,
    `3060 bandi kaydi: veri ${lo30}-${hi30}`);
  assert.ok(deck.includes('67–71') && lo20 === 67.2 && hi20 === 70.7,
    `2080 bandi kaydi: veri ${lo20}-${hi20}`);

  const top = st.pairs[0];
  assert.strictEqual(top.n, 531);
  assert.ok(deck.includes('%46,52') && deck.includes('%0,94') && deck.includes('45,57'),
    'KV cokusu rakamlari sunumdan dustu');
  assert.ok(deck.includes(String(top.only_a)), 'ayrik cift sayisi sunumda yok');
  assert.ok(deck.includes('1,307'), "Cohen's h sunumda yok");
  assert.strictEqual(st.constraints.length, 192);
  assert.ok(deck.includes('192'), '192 kisi gözetimi sunumda yok');
  assert.ok(deck.includes(`${runs.length}<`), `kosum sayisi (${runs.length}) sunumda yok`);
  assert.ok(deck.includes(`${st.pairs.length}<`), `McNemar cift sayisi (${st.pairs.length}) sunumda yok`);
});

/* ---------- 10. Yayinlanan ikililer ---------- */
/* Site "indirdigin dosyanin ozetini SHA256SUMS.txt ile karsilastir" diyor. O
 * yuzden uc sey ayni anda dogru olmali: tools/'deki baytlar, manifest, SUMS
 * dosyasi. Ucunden biri bayatlarsa test kirilir ve yeniden uretmeyi soyler. */
test('tools/: 6 ikili, manifest ve SHA256SUMS ayni baytlari gosteriyor', () => {
  const crypto = require('crypto');
  const mf = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'tool_manifest.json'), 'utf8'));
  assert.ok(mf.binaries.length >= 6, `manifestte ${mf.binaries.length} ikili`);

  const sumsTxt = fs.readFileSync(path.join(ROOT, 'tools', 'SHA256SUMS.txt'), 'utf8');
  const sums = new Map([...sumsTxt.matchAll(/([0-9a-f]{64})\s+(\S+)/g)].map(m => [m[2], m[1]]));
  assert.strictEqual(sums.size, mf.binaries.length, 'SUMS ile manifest ayni sayida dosya icermeli');

  const seen = new Set();
  for (const b of mf.binaries) {
    const p = path.join(ROOT, 'tools', b.file);
    assert.ok(fs.existsSync(p), `ikili yayinlanmamis: tools/${b.file}`);
    const buf = fs.readFileSync(p);
    const real = crypto.createHash('sha256').update(buf).digest('hex');
    assert.strictEqual(real, b.sha256,
      `${b.file}: baytlar manifestle ayni degil — python scripts/write_tool_sums.py + manifesti guncelle`);
    assert.strictEqual(buf.length, b.size_bytes, `${b.file}: boyut yanlis`);
    assert.strictEqual(sums.get(b.file), real, `${b.file}: SHA256SUMS.txt bayat`);
    seen.add(b.file);
  }
  for (const [name] of sums) assert.ok(seen.has(name), `SUMS'te manifestte olmayan dosya: ${name}`);

  // SECURIY.md bu yolu soyluyor; yanlis yol = kullanici dogrulama yapamaz.
  const sec = fs.readFileSync(path.join(ROOT, 'SECURITY.md'), 'utf8');
  for (const p of ['tools/SHA256SUMS.txt', 'tools/SHA256SUMS.json']) {
    assert.ok(sec.includes(p), `SECURITY.md ${p} yolundan soz ediyor, dosya olmali`);
    assert.ok(fs.existsSync(path.join(ROOT, p)), `${p} yok`);
  }
  const sumsJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'tools', 'SHA256SUMS.json'), 'utf8'));
  assert.strictEqual(sumsJson.version, mf.version, 'SUMS surumu manifestle ayni olmali');
});

/* ---------- 11. Model aynası ---------- */
/* Aynanin tek anlami var: sitede pinledigimiz ozet ile indirilen dosya ayni sey.
 * Bu yuzden ayna kaydi katalog kaydiyla birebir ayni olmak zorunda; politika da
 * "yalnizca yeniden dagitilabilir lisans" + "asset basina 2 GiB". */
const REDISTRIBUTABLE = ['apache-2.0', 'mit'];

test('model aynasi: katalog piniyle birebir ayni dosya, dagitilabilir lisans', () => {
  const mm = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'model_mirror.json'), 'utf8'));
  const cat = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'model_catalog.json'), 'utf8')).models;
  const byId = new Map(cat.map(m => [m.id, m]));
  assert.ok(mm.files.length >= 1, 'aynada en az bir dosya olmali');

  for (const f of mm.files) {
    const m = byId.get(f.catalog_id);
    assert.ok(m, `ayna kaydi katalopta yok: ${f.catalog_id}`);
    assert.strictEqual(f.sha256, m.sha256, `${f.file}: ayna ozeti katalog piniyle ayni degil`);
    assert.strictEqual(f.size_bytes, m.file_bytes, `${f.file}: boyut katalogla ayni degil`);
    assert.strictEqual(f.file, m.file, `${f.file}: dosya adi katalogla ayni degil`);
    assert.strictEqual(f.license, m.license, `${f.file}: lisans katalogla ayni degil`);
    assert.ok(REDISTRIBUTABLE.includes(f.license),
      `${f.file}: lisans yeniden dagitima acik degil (${f.license}) — aynalanamaz`);
    const u = new URL(f.download_url);
    assert.strictEqual(u.protocol, 'https:');
    assert.strictEqual(u.hostname, 'github.com', 'indirme linki release assetine gitmeli');
    assert.ok(u.pathname.includes(`/releases/download/${mm.release.tag}/`),
      `${f.file}: link ${mm.release.tag} release'inin asset'i degil`);
    assert.strictEqual(u.pathname.endsWith('/' + f.file), true, 'link dosya adina bitmiyor');
    assert.ok(mm.release.tag && /^https:\/\/github\.com\/.+\/releases\/tag\//.test(mm.release.url));
    assert.ok(/^https:\/\/github\.com\/.+\/releases\/download\//.test(mm.release.sums_url));
  }

  for (const s of mm.not_mirrored || []) {
    const m = byId.get(s.catalog_id);
    assert.ok(m, `aynalanmayan kayit katalopta yok: ${s.catalog_id}`);
    if (s.reason === 'asset_2gib_limit') {
      assert.ok(s.size_bytes > 2 * 1073741824,
        `${s.file}: 2 GiB altinda ama "tavan" gerekcesiyle aynalanmamis`);
    }
    if (m.license && !REDISTRIBUTABLE.includes(m.license)) {
      assert.notStrictEqual(s.reason, 'asset_2gib_limit',
        `${s.file}: asil engel lisans, tavan degil`);
    }
  }
});

test('model aynasi: arayuzde gorunur ve iki dilde de baglanti veriyor', async () => {
  const chrome = findChrome();
  if (!chrome) { console.log('[atlandi] tarayici yok'); return; }
  const puppeteer = require('puppeteer-core');
  const browser = await puppeteer.launch({
    executablePath: chrome, headless: 'new',
    args: ['--no-sandbox', '--disable-dev-shm-usage']
  });
  try {
    for (const lang of LANGS) {
      const page = await browser.newPage();
      const errors = [];
      page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
      page.on('pageerror', e => errors.push('pageerror: ' + e.message));
      await page.goto(`${BASE}/index.html?lang=${lang}`, { waitUntil: 'networkidle0', timeout: 30000 });
      await page.waitForFunction(() => {
        const s = document.querySelector('#mirror-slot a[href*="releases/download"]');
        return !!s;
      }, { timeout: 15000 });

      const mm = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'model_mirror.json'), 'utf8'));
      const short = mm.files[0].sha256.slice(0, 24);
      const got = await page.evaluate((needle) => {
        const slot = document.querySelector('#mirror-slot');
        const a = slot.querySelector('a[href*="releases/download"]');
        return {
          href: a.href,
          text: a.textContent.trim(),
          hasSha: slot.textContent.replace(/\s+/g, '').includes(needle),
          honestNote: /laboratuvar|lab /i.test(slot.textContent),
          chars: slot.textContent.length
        };
      }, short);
      assert.ok(got.href.endsWith('.gguf'), `${lang}: indirme linki gguf degil: ` + got.href);
      assert.ok(got.hasSha, `${lang}: yayinlanan ozet (${short}) arayuzde yok`);
      assert.ok(got.honestNote, `${lang}: olcum/ayna siniri notu arayuzde yok`);
      assert.ok(got.chars > 200, `${lang}: ayna karti bos kalmis (${got.chars} karakter)`);
      assert.deepStrictEqual(errors, [], `${lang}: konsol hatasi ` + errors.join(' | '));
      await page.close();
    }
  } finally {
    await browser.close();
  }
});

/* ---------- 12. Yol haritasi durulugu ---------- */
/* Yol haritasi pazarlama malzemesi degil, tarih sozu. Uc sey zorunlu:
 *  1) her faz tam olarak bir durum rozeti tasir (yayinda | plan),
 *  2) ay araliklari iki dilde de ayni sayilari tasir ve faz sirasini bozmaz,
 *  3) sunumdaki "N–M ay" bantlari sitedeki bir faz bandinin icinde kalir.
 * Fazlar regex'le degil etiket sinirindan dogranir; ici yapi degisse de kirilmasin. */
test('yol haritasi: rozet, tarih sirasi ve site/sunum tutarliligi', () => {
  const html = readIndex();
  const dict = JSON.parse(fs.readFileSync(path.join(ROOT, 'i18n', 'strings.json'), 'utf8'));

  const start = html.indexOf('<div class="timeline">');
  assert.ok(start >= 0, 'timeline blogu bulunamadi');
  const timeline = html.slice(start, html.indexOf('</section>', start));
  const marks = [...timeline.matchAll(/<div class="phase[^"]*">/g)];
  assert.ok(marks.length >= 4, `faz sayisi ${marks.length}`);
  const phases = marks.map((m, i) =>
    timeline.slice(m.index, i + 1 < marks.length ? marks[i + 1].index : timeline.length));

  const band = s => {
    const m = /AY\s*(\d+)\s*[–-]\s*(\d+)/.exec(s) || /MONTH\s*(\d+)\s*[–-]\s*(\d+)/.exec(s);
    return m ? { a: Number(m[1]), b: Number(m[2]) } : null;
  };

  const bands = [];
  let done = 0, plan = 0;
  phases.forEach((p, i) => {
    const chips = [...p.matchAll(/<em class="pstat([^"]*)" data-i18n="(roadmap\.(?:done|plan))">/g)];
    assert.strictEqual(chips.length, 1, `faz ${i + 1}: tam olarak bir durum rozeti olmali`);
    if (chips[0][2] === 'roadmap.done') done++; else plan++;

    // Ay etiketi iki dilli olmali; EN modunda "AY" gosterilmez.
    const mk = `roadmap.p${i + 1}m`;
    assert.ok(new RegExp(`<small data-i18n="${mk}">`).test(p), `faz ${i + 1}: ay etiketi i18n'e bagli degil`);
    const v = dict[mk];
    assert.ok(Array.isArray(v) && v[0] && v[1], `${mk} iki dilde de dolu olmali`);
    const tr = band(v[0]), en = band(v[1]);
    assert.ok(tr && en, `${mk} "AY a–b" / "MONTH a–b" biciminde olmali`);
    assert.deepStrictEqual(tr, en, `${mk}: TR ve EN ayni ay araligini soylemeli`);
    assert.ok(tr.b > tr.a && tr.a >= 0 && tr.b <= 12, `${mk}: 0-12 ay cakisi disinda: ${v[0]}`);
    bands.push(tr);

    assert.ok(new RegExp(`data-i18n="roadmap\\.p${i + 1}t"`).test(p), `faz ${i + 1}: baslik anahtari eksik`);
    assert.ok(new RegExp(`data-i18n="roadmap\\.p${i + 1}p"`).test(p), `faz ${i + 1}: metin anahtari eksik`);
  });

  assert.ok(done >= 1, 'hicbir faz "yayinda" degil — yapilan is gorunmuyor');
  assert.ok(plan >= 1, 'hicbir faz "plan" degil — yapilacaklar oldugu gibi yazilmamis');
  bands.forEach((b, i) => {
    if (i) assert.ok(b.a >= bands[i - 1].a, `faz ${i + 1} geriye gidiyor: ${bands[i - 1].a} -> ${b.a}. ay`);
  });

  // Efsane (legend) ekranda olmali ve sozlukle ayni metni tasimali (JS'siz gorunum dahil).
  const legend = html.match(/data-i18n="roadmap\.legend">([^<]+)</);
  assert.ok(legend, 'yol haritasi efsanesi yok');
  assert.strictEqual(legend[1].trim(), dict['roadmap.legend'][0],
    'index.html varsayilan efsane metni sozlukten sapmis');

  // Sunumdaki plan bantlari sitedeki faz bantlarinin icinde kalmali; iki anlati ayni tarihi soylemeli.
  const deck = fs.readFileSync(path.join(ROOT, 'sunum.html'), 'utf8');
  const deckBands = [...deck.matchAll(/class="plan"\s*>\s*(\d+)\s*[–-]\s*(\d+)\s*ay/g)]
    .map(m => ({ a: Number(m[1]), b: Number(m[2]) }));
  assert.ok(deckBands.length >= 3, 'sunumda plan bandi bulunamadi');
  for (const d of deckBands) {
    assert.ok(bands.some(s => d.a >= s.a && d.b <= s.b),
      `sunum bandi ${d.a}–${d.b} ay sitedeki hicbir faz bandinin icinde degil`);
  }
  deckBands.forEach((d, i) => {
    if (i) assert.ok(d.a >= deckBands[i - 1].a, 'sunum bantlari ay sirasini bozuyor');
  });

  // Rozetler gorsel olarak ayrismali; aksi halde etiket dekorasyona doner.
  const css = fs.readFileSync(path.join(ROOT, 'styles.css'), 'utf8');
  assert.ok(/pstat--plan\{[^}]*rgba\(242,181,68/.test(css.replace(/\s+/g, '')),
    'plan rozetinin rengi olculerden ayrismiyor');
});
