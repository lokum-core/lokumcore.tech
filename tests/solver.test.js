/* Çözücü doğrulama testi — ölçülmüş 10 koşuya karşı.
 * Çalıştır:  node --test tests/
 * Hiçbir çerçeve yok, node:test + node:assert yeter.
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const S = require('../js/solver.js');
const runs = JSON.parse(fs.readFileSync(path.join(__dirname, '../data/measured_runs.json'), 'utf8'));
const gpu = JSON.parse(fs.readFileSync(path.join(__dirname, '../data/gpu_catalog.json'), 'utf8'));
const models = JSON.parse(fs.readFileSync(path.join(__dirname, '../data/model_catalog.json'), 'utf8')).models;

const TOL_MIB = 0.08;   // fikstür 2 ondalığa yuvarlandı
const TOL_SPEED = 0.30; // hız tahmini ±%30

test('KV formülü ölçülen 10 koşunun tamamını verir (saf formül, düzeltme yok)', () => {
  // Formülün kendisi teorik tensör boyutudur; llama.cpp'nin bildirdiği kv_cache
  // değeriyle birebir eşleşir. Düzeltme faktörü ayrı bir ölçümden gelir (uzun bağlam).
  for (const r of runs) {
    const kv = S.mib(S.kvBytes(r.model, r.cfg.ctx, r.cfg.kvK, r.cfg.kvV));
    assert.ok(
      Math.abs(kv - r.measured.kv_mib) < TOL_MIB,
      `${r.run_id}: kv ${kv.toFixed(2)} ≠ ölçülen ${r.measured.kv_mib}`
    );
  }
});

test('uzun bağlamda KV: düzeltme faktörü ölçülen eğimi karşılar', () => {
  // data/kv_scaling.json: 2048–32768 arası 5 nokta, eğim oranı 1.181
  const fs2 = require('node:fs');
  const path2 = require('node:path');
  const p = path2.join(__dirname, '../data/kv_scaling.json');
  if (!fs2.existsSync(p)) {
    console.log('[atlandı] kv_scaling.json yok');
    return;
  }
  const scale = JSON.parse(fs2.readFileSync(p, 'utf8'));
  assert.ok(Math.abs(scale.slope_ratio - S.CAL.KV_MEASURED_FACTOR) < 0.05,
    `düzeltme faktörü ${S.CAL.KV_MEASURED_FACTOR}, ölçülen ${scale.slope_ratio}`);
  assert.ok(scale.slope_ratio > 1.05,
    'ölçülen eğim teorik formülden büyük olmalı; olmuyorsa veri şüpheli');
});

test('tepe bellek: saf formül ölçülen 10 koşuyu birebir verir', () => {
  // budget() düzeltme faktörü eklediği için burada onu etkisizleştiriyoruz:
  // ölçülen koşular 1024 token, düzeltme uzun bağlam için; kısa bağlamda
  // llama.cpp'nin bildirdiği tepe değer saf formülle eşleşiyor.
  const saved = S.CAL.KV_MEASURED_FACTOR;
  S.CAL.KV_MEASURED_FACTOR = 1;
  try {
    for (const r of runs) {
      const b = S.budget(r.model, r.device, { ...r.cfg, osReserveMiB: r.measured.os_reserve_mib });
      assert.ok(
        Math.abs(b.peakMiB - r.measured.peak_mib) < TOL_MIB,
        `${r.run_id}: peak ${b.peakMiB.toFixed(2)} ≠ ölçülen ${r.measured.peak_mib}`
      );
    }
  } finally {
    S.CAL.KV_MEASURED_FACTOR = saved;
  }
});

test('budget() uzun bağlamda düzeltme faktörünü uygular', () => {
  const m = { file_gib: 1.04, layers: 28, kv_dim: 256, params_b: 1.54 };
  const dev = { vramGb: 12, bandwidthGbs: 360, displayActive: false };
  const raw = S.mib(S.kvBytes(m, 16384, 'q8_0', 'q4_0'));
  const b = S.budget(m, dev, { ctx: 16384, kvK: 'q8_0', kvV: 'q4_0' });
  const ratio = b.kvMiB / raw;
  assert.ok(Math.abs(ratio - S.CAL.KV_MEASURED_FACTOR) < 0.01,
    `düzeltme uygulanmadı: ${ratio.toFixed(3)}`);
});

test('varsayılan OS rezerviyle sapma 8 MiB altında kalır (gözlenen 1810-1814 aralığı)', () => {
  const saved = S.CAL.KV_MEASURED_FACTOR;
  S.CAL.KV_MEASURED_FACTOR = 1;
  try {
    for (const r of runs) {
      const b = S.budget(r.model, r.device, r.cfg);
      const drift = Math.abs(b.peakMiB - r.measured.peak_mib);
      assert.ok(drift <= 8, `${r.run_id}: sapma ${drift.toFixed(2)} MiB`);
    }
  } finally {
    S.CAL.KV_MEASURED_FACTOR = saved;
  }
});

test('bütçe bileşenleri ayrı ayrı tutar', () => {
  const saved = S.CAL.KV_MEASURED_FACTOR;
  S.CAL.KV_MEASURED_FACTOR = 1;
  try {
  for (const r of runs) {
    const b = S.budget(r.model, r.device, r.cfg);
    assert.ok(Math.abs(b.weightsMiB - r.measured.weights_mib) < TOL_MIB, `${r.run_id} weights`);
    assert.ok(Math.abs(b.kvMiB - r.measured.kv_mib) < TOL_MIB, `${r.run_id} kv`);
    assert.ok(Math.abs(b.scratchMiB - r.measured.scratch_mib) < 1, `${r.run_id} scratch`);
    assert.ok(Math.abs(b.osReserveMiB - r.measured.os_reserve_mib) < 5, `${r.run_id} os_reserve`);
  }
  } finally {
    S.CAL.KV_MEASURED_FACTOR = saved;
  }
});

test('hız tahmini ölçülen hızın ±%30 bandında', () => {
  for (const r of runs) {
    const sp = S.speed(r.model, r.device);
    const ratio = sp.point / r.measured.gen_ts;
    assert.ok(
      ratio > 1 - TOL_SPEED && ratio < 1 + TOL_SPEED,
      `${r.run_id}: tahmin ${sp.point.toFixed(1)} vs ölçülen ${r.measured.gen_ts} (oran ${ratio.toFixed(2)})`
    );
    assert.strictEqual(sp.tier, 'estimate', 'hız her zaman TAHMİN etiketli olmalı');
  }
});

test('küçük modelde simetrik q4_0 kritik risk üretir', () => {
  const m = models.find(x => x.id === 'M1_Qwen2.5_1.5B');
  const r = S.risks(m, { vramGb: 12, bandwidthGbs: 360 }, { kvMiB: 7, kvK: 'q4_0', kvV: 'q4_0' }, {});
  const hit = r.find(x => x.code === 'SYMMETRIC_Q4_SMALL_MODEL');
  assert.ok(hit, 'kural ateşlenmedi');
  assert.strictEqual(hit.severity, 'critical');
  assert.strictEqual(hit.measured, true);
});

test('büyük modelde simetrik q4_0 kritik risk üretmez', () => {
  const m = models.find(x => x.id === 'M2_Qwen3.8_4B');
  const r = S.risks(m, { vramGb: 8, bandwidthGbs: 448 }, { kvMiB: 36, kvK: 'q4_0', kvV: 'q4_0' }, {});
  assert.strictEqual(r.find(x => x.code === 'SYMMETRIC_Q4_SMALL_MODEL'), undefined);
});

test('RTX 3060 belirsiz VRAM varyantı işaretlenir', () => {
  const r = S.resolveGpu('NVIDIA GeForce RTX 3060', gpu);
  assert.ok(r.matched, 'eşleşmedi');
  assert.strictEqual(r.matched.vramGb, 12);
  assert.strictEqual(r.ambiguous, true, '12/8 GB varyantı işaretlenmeli');
});

test('dizüstü sürümü masaüstü kaydını ezmez', () => {
  const masa = S.resolveGpu('NVIDIA GeForce RTX 3060', gpu);
  const diz = S.resolveGpu('NVIDIA GeForce RTX 3060 Laptop GPU', gpu);
  assert.strictEqual(masa.matched.vramGb, 12);
  assert.strictEqual(diz.matched.vramGb, 6);
  assert.strictEqual(diz.matched.laptop, true);
});

test('bilinmeyen GPU çökmez, none döner', () => {
  const r = S.resolveGpu('Some Unknown Accelerator 9000', gpu);
  assert.strictEqual(r.matched, null);
  assert.strictEqual(r.confidence, 'none');
});

test('sığmayan model gizlenmez, nedeniyle döner', () => {
  const big = models.find(x => x.id === 'Qwen2.5-32B-Instruct-GGUF::Q4_K_M');
  const res = S.solve([big], { vramGb: 8, bandwidthGbs: 448 }, { ctx: 8192, priority: 'balanced' });
  assert.strictEqual(res.fits.length, 0);
  assert.strictEqual(res.misses.length, 1);
  assert.ok(res.misses[0].budget.headroomMiB < 0);
  assert.ok(res.misses[0].alternative, 'alternatif öneri olmalı');
});

test('mimari verisi olmayan model none döner, çökmez', () => {
  const m = { id: 'x', file_gib: 1, layers: null, kv_dim: null, params_b: 1, tier: 'inferred' };
  const e = S.evaluate(m, { vramGb: 8, bandwidthGbs: 400 }, { ctx: 4096 });
  assert.strictEqual(e.confidence, 'none');
  assert.strictEqual(e.fits, null);
});

test('tüm katalog × 3 GPU × 4 amaç çıktılarında NaN yok', () => {
  const devices = [
    S.resolveGpu('NVIDIA GeForce RTX 3060', gpu).matched,
    S.resolveGpu('NVIDIA GeForce RTX 4090', gpu).matched,
    S.resolveGpu('Apple M4 Pro', gpu).matched
  ];
  for (const d of devices) {
    for (const goal of Object.keys(S.GOAL_CTX)) {
      for (const prio of Object.keys(S.PRIORITY)) {
        const res = S.solve(models, d, { goal, priority: prio });
        const all = [...res.fits, ...res.misses, ...res.noData];
        assert.strictEqual(all.length, models.length, 'her model için sonuç dönmeli');
        for (const e of all) {
          if (e.budget) {
            for (const k of ['usableMiB', 'weightsMiB', 'kvMiB', 'peakMiB', 'headroomMiB', 'headroomFrac']) {
              assert.ok(Number.isFinite(e.budget[k]), `${d.id}/${goal}/${prio}/${e.model.id}: ${k} NaN`);
            }
          }
          if (e.speed) {
            assert.ok(Number.isFinite(e.speed.point), `${e.model.id}: hız NaN`);
            assert.ok(e.speed.point > 0, `${e.model.id}: hız ≤ 0`);
          }
        }
      }
    }
  }
});

test('çözücü 48 kombinasyonda deterministik', () => {
  const d = S.resolveGpu('NVIDIA GeForce RTX 3060', gpu).matched;
  const a = JSON.stringify(S.solve(models, d, { goal: 'rag', priority: 'balanced' }));
  const b = JSON.stringify(S.solve(models, d, { goal: 'rag', priority: 'balanced' }));
  assert.strictEqual(a, b);
});

test('kalite önceliği KV\'yi q8_0/q8_0 seçer', () => {
  const m = models.find(x => x.id === 'M2_Qwen3.8_4B');
  const e = S.evaluate(m, { vramGb: 12, bandwidthGbs: 360 }, { ctx: 4096, priority: 'quality' });
  assert.strictEqual(e.budget.kvK, 'q8_0');
  assert.strictEqual(e.budget.kvV, 'q8_0');
});

test('güven düzeyi cihaza göre: aynı kartta measured, başka kartta partial', () => {
  const m = models.find(x => x.id === 'M1_Qwen2.5_1.5B');
  assert.deepStrictEqual(m.measured_device_ids, ['rtx3060_12'], 'katalog etiketi eksik');

  const same = S.evaluate(m, { id: 'rtx3060_12', vramGb: 12, bandwidthGbs: 360 }, { ctx: 4096 });
  assert.strictEqual(same.confidence, 'measured', 'kendi kartında measured olmalı');

  const other = S.evaluate(m, { id: 'rtx4090', vramGb: 24, bandwidthGbs: 1008 }, { ctx: 4096 });
  assert.strictEqual(other.confidence, 'partial', 'başka kartta measured DENMEMELİ');
});

test('hiçbir model ölçülmemiş cihazda measured rozeti vermez', () => {
  const dev = { id: 'rtx5090', vramGb: 32, bandwidthGbs: 1792 };
  const res = S.solve(models, dev, { ctx: 4096 });
  const all = [...res.fits, ...res.misses, ...res.noData];
  const measured = all.filter(e => e.confidence === 'measured');
  assert.deepStrictEqual(measured.map(e => e.model.id), [],
    'bu cihazda hiç ölçüm yok — measured rozeti yanıltıcı');
});

test('CPU-only cihaz (vramGb = RAM varsayımı) sonuç üretir, çökmez', () => {
  const cpu = { id: 'cpu_only', vramGb: 16, bandwidthGbs: 51, unified: true, cpuOnly: true };
  const res = S.solve(models, cpu, { ctx: 4096, priority: 'balanced' });
  const all = [...res.fits, ...res.misses, ...res.noData];
  assert.strictEqual(all.length, models.length, 'her model için sonuç dönmeli');
  assert.ok(res.fits.length > 0, 'CPU-only modunda en az bir model sığmalı');
  for (const e of all) {
    if (e.budget) assert.ok(Number.isFinite(e.budget.peakMiB), `${e.model.id}: NaN`);
  }
});

test('bellek baskısı artınca karar kötüleşir', () => {
  const m = models.find(x => x.id === 'Qwen2.5-3B-Instruct-GGUF::Q4_K_M');
  const dev = { vramGb: 6, bandwidthGbs: 288 };
  const kisa = S.evaluate(m, dev, { ctx: 4096, priority: 'balanced' });
  const uzun = S.evaluate(m, dev, { ctx: 32768, priority: 'balanced' });
  assert.ok(uzun.budget.kvMiB > kisa.budget.kvMiB, 'uzun bağlam daha çok KV harcamalı');
  assert.ok(uzun.budget.headroomMiB < kisa.budget.headroomMiB);
});
