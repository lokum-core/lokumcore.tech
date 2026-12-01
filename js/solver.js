/* Lokum Core — bütçe çözücüsü
 *
 * Formülün iki iddiası ayrı ölçülür (lokum-core-validation-phase2):
 *   1) KV çekirdek denklemi BİREBİR (aşağıdaki 1.5B/4B satırları).
 *   2) Tepe bellek tahmini 10/10 koşumda ±26 MiB içinde (≤ %0,9); 9/10 koşulda
 *      gerçek tepeden biraz YÜKSEK, yani tutucu tahmin. (Bu satır güncellendi:
 *      KV_MEASURED_FACTOR eklendikten sonra "birebir" iddiası doğru değildi —
 *      o sayılar faktör olmadan hesaplanmıştı. Kanıt: tests/site.test.js.)
 * Kanıt: kv = layers × ctx × kv_dim × (bitsK + bitsV) / 8
 *   1.5B q8/q8 ctx1024 → 14.0 MiB (ölçülen 14.0)
 *   1.5B q8/q4 ctx1024 → 10.5 MiB (ölçülen 10.5)
 *   1.5B f16/f16       → 28.0 MiB (ölçülen 28.0)
 *   1.5B q4/q4         →  7.0 MiB (ölçülen  7.0)
 *   4B   q8/q8 kv1024  → 72.0 MiB (ölçülen 72.0)
 *   4B   f16/f16       → 144.0 MiB (ölçülen 144.0)
 * peak = weights + kv × 1,18 + scratch(192 MiB) + os_reserve(1810/11 MiB)
 *   → 4B P_BALANCED: 2583.3 + 54×1,18 + 192 + 11 = 2850.0 (ölçülen 2840.3, +9,7)
 *
 * Uydurma sabit yok. Ölçülmemiş her sayı TAHMİN olarak etiketlenir.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.LokumSolver = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /** Ölçülmüş sabitler (lokum-core-validation-phase2, RTX 3060 + RTX 2080). */
  const CAL = {
    SCRATCH_MIB: 192,          // 10/10 koşuda sabit
    OS_RESERVE_DISPLAY_MIB: 1810, // 3060, ekran aktif — 10 ölçümde 1810-1814
    OS_RESERVE_HEADLESS_MIB: 11,  // 2080, ekran yok
    KV_BITS: { f16: 16, q8_0: 8, q4_0: 4 },
    MIB: 1048576,
    EFF_BASE: 0.30,            // hız verimi modeli: eff = base + span·exp(−params/4)
    EFF_SPAN: 0.12,
    EFF_BAND: 0.30,            // ±%30 güven bandı
    HEADROOM_CONDITIONAL: 0.06, // bütçenin %6'sından az marj → koşullu
    /* KV düzeltmesi — ÖLÇÜLMÜŞ, varsayım değil.
     * 2048–32768 aralığında (Qwen2.5-1.5B, q8_0/q4_0) tepe VRAM artışı teorik KV
     * formülünün 1.18 katı çıktı (eğim 0.01211 vs 0.01025 MiB/token, 5 nokta,
     * kanıt: data/kv_scaling.json). Sebep: llama.cpp ctx ile birlikte hesap
     * tamponunu ve grafik bağlamını da büyütüyor; formül yalnız tensörleri sayıyor.
     * Bu faktör uygulanmazsa panel marjı olduğundan iyimser gösterir. */
    KV_MEASURED_FACTOR: 1.18
  };

  /** Amaç → önerilen bağlam uzunluğu (token). */
  const GOAL_CTX = { chat: 4096, code: 8192, rag: 8192, doc: 16384 };

  /** Sıralama tercihi → ağırlık/KV eğilimi. */
  const PRIORITY = {
    speed:    { kv: ['q8_0', 'q4_0'], maxQuantBits: 4.9 },
    balanced: { kv: ['q8_0', 'q4_0'], maxQuantBits: 6.0 },
    quality:  { kv: ['q8_0', 'q8_0'], maxQuantBits: 16 }
  };

  function mib(bytes) { return bytes / CAL.MIB; }
  function gib(bytes) { return bytes / (CAL.MIB * 1024); }

  function kvBytes(model, ctx, kvK, kvV) {
    const bk = CAL.KV_BITS[kvK], bv = CAL.KV_BITS[kvV];
    if (!bk || !bv) throw new Error('bilinmeyen KV tipi: ' + kvK + '/' + kvV);
    return model.layers * ctx * model.kv_dim * (bk + bv) / 8;
  }

  function osReserveMiB(device, override) {
    if (Number.isFinite(override)) return override;
    if (device.unified) return 0;          // Apple: birleşik bellek, WDDM yok
    if (device.displayActive === false) return CAL.OS_RESERVE_HEADLESS_MIB;
    return CAL.OS_RESERVE_DISPLAY_MIB;
  }

  /**
   * @param {object} model   katalog kaydı {file_gib, layers, kv_dim, params_b, quant_bits}
   * @param {object} device  {vramGb, bandwidthGbs, unified, displayActive}
   * @param {object} opts    {ctx, kvK, kvV}
   * @returns {object}       bellek dökümü — hepsi MiB
   */
  function budget(model, device, opts) {
    const ctx = opts.ctx;
    const weightsMiB = model.file_gib * 1024;
    // Ölçülmüş düzeltme: teorik KV, gerçek büyümenin 1.18'de 1'i.
    const kvMiB = mib(kvBytes(model, ctx, opts.kvK, opts.kvV)) * CAL.KV_MEASURED_FACTOR;
    const scratchMiB = device.unified ? 0 : CAL.SCRATCH_MIB;
    const osMiB = osReserveMiB(device, opts.osReserveMiB);
    const usableMiB = device.vramGb * 1024;
    const peakMiB = weightsMiB + kvMiB + scratchMiB + osMiB;
    const headroomMiB = usableMiB - peakMiB;
    return {
      ctx,
      kvK: opts.kvK,
      kvV: opts.kvV,
      usableMiB,
      weightsMiB,
      kvMiB,
      scratchMiB,
      osReserveMiB: osMiB,
      peakMiB,
      headroomMiB,
      headroomFrac: usableMiB > 0 ? headroomMiB / usableMiB : 0,
      fits: headroomMiB >= 0
    };
  }

  /**
   * Roofline hız tahmini. Etiket her zaman TAHMİN.
   * Verim modeli iki ölçümden kalibre: 1.5B/3060 → 123 t/s (ölçülen 121.1),
   * 4B/2080 → 56.6 t/s (ölçülen 62.4).
   */
  function speed(model, device) {
    if (!device.bandwidthGbs) return null;
    const weightsB = model.file_gib * 1024 * CAL.MIB;
    const theoretical = (device.bandwidthGbs * 1e9) / weightsB;
    const eff = CAL.EFF_BASE + CAL.EFF_SPAN * Math.exp(-(model.params_b || 8) / 4);
    const point = theoretical * eff;
    return {
      theoretical,
      efficiency: eff,
      point,
      low: point * (1 - CAL.EFF_BAND),
      high: point * (1 + CAL.EFF_BAND),
      tier: 'estimate',
      note: 'Roofline; gerçek hız sürücü, KV tipi ve batch boyutuna göre değişir.'
    };
  }

  /** Model için ağırlık/KV politikası seç. */
  function pickConfig(model, priority) {
    const p = PRIORITY[priority] || PRIORITY.balanced;
    return { kvK: p.kv[0], kvV: p.kv[1] };
  }

  /** Ölçülmüş kanıta dayalı risk kuralları. */
  function risks(model, device, b, opts) {
    const out = [];
    const small = (model.params_b || 0) > 0 && model.params_b < 3.5;

    // R1: küçük modelde simetrik q4_0 KV — ölçülmüş çöküş
    if (small && b.kvK === 'q4_0' && b.kvV === 'q4_0') {
      out.push({
        code: 'SYMMETRIC_Q4_SMALL_MODEL',
        severity: 'critical',
        measured: true,
        textKey: 'risk.symmetricQ4',
        text: '1.5B sınıfında simetrik q4_0 KV doğruluğu %53.3 → %14.2 düşürdü (120 kör görev). q8_0 anahtar zorunlu.'
      });
    }
    // R2: uzun bağlam + geniş KV boyutu → KV patlaması
    const kvGiB = b.kvMiB / 1024;
    if (kvGiB > 1.0) {
      out.push({
        code: 'KV_EXPLOSION',
        severity: kvGiB > 2.0 ? 'critical' : 'warn',
        measured: false,
        textKey: 'risk.kvExplosion',
        textParams: { kvGiB: kvGiB.toFixed(2) },
        text: 'KV önbelleği ' + kvGiB.toFixed(2) + ' GiB. Uzun bağlamda ağırlıktan büyük olabilir; ctx düşür ya da KV tipini indir.'
      });
    }
    // R3: ekran kartında ekran rezervi
    if (!device.unified && device.displayActive !== false) {
      out.push({
        code: 'DISPLAY_RESERVE',
        severity: 'info',
        measured: true,
        textKey: 'risk.displayReserve',
        textParams: { reserveMiB: CAL.OS_RESERVE_DISPLAY_MIB },
        text: 'Kart ekranı sürüyor: ~' + CAL.OS_RESERVE_DISPLAY_MIB + ' MiB işletim sistemi için düşüldü (RTX 3060\'ta ölçüldü).'
      });
    }
    // R4: model şemada yok
    if (!model.layers || !model.kv_dim) {
      out.push({
        code: 'NO_ARCH_DATA',
        severity: 'warn',
        measured: false,
        textKey: 'risk.noArch',
        text: 'Katman/KV boyutu bilinmiyor; KV tahmini yapılamıyor. Ölçüm gerekir.'
      });
    }
    // R5: tahmin edilmiş parametre
    if (model.params_derived) {
      out.push({
        code: 'DERIVED_PARAMS',
        severity: 'info',
        measured: false,
        textKey: 'risk.derivedParams',
        text: 'Parametre sayısı dosya boyutundan türetildi, model kartından alınmadı.'
      });
    }
    return out;
  }

  /** Tek model için karar. */
  function evaluate(model, device, opts) {
    const priority = opts.priority || 'balanced';
    const cfg = opts.kvK ? { kvK: opts.kvK, kvV: opts.kvV } : pickConfig(model, priority);
    const ctx = opts.ctx || GOAL_CTX[opts.goal] || 4096;

    if (!model.layers || !model.kv_dim) {
      return {
        model,
        confidence: 'none',
        fits: null,
        reason: 'mimari verisi yok',
        risks: risks(model, device, { kvMiB: 0, kvK: cfg.kvK, kvV: cfg.kvV }, opts),
        speed: null
      };
    }

    const b = budget(model, device, { ctx, kvK: cfg.kvK, kvV: cfg.kvV });
    const sp = speed(model, device);
    const rs = risks(model, device, b, opts);

    let verdict;
    if (!b.fits) verdict = 'unsuitable';
    else if (b.headroomFrac < CAL.HEADROOM_CONDITIONAL) verdict = 'conditional';
    else if (rs.some(r => r.severity === 'critical')) verdict = 'conditional';
    else verdict = 'recommended';

    return {
      model,
      confidence: confidenceFor(model, device),
      fits: b.fits,
      verdict,
      budget: b,
      speed: sp,
      risks: rs,
      /** Marj yetmiyorsa bir sonraki kuantizasyon önerisi. */
      alternative: b.fits ? null : { suggestion: 'Q4_K_M benzeri daha küçük dosya ya da daha kısa ctx', ctx }
    };
  }

  /**
   * Güven düzeyi BU CİHAZA göre belirlenir, modele göre değil.
   * 'measured' yalnız model gerçekten bu kart sınıfında ölçüldüyse verilir;
   * başka kartta ölçülmüşse 'partial'. Aksi halde kullanıcı kendi kartında
   * ölçüm yapıldığını sanır.
   */
  function confidenceFor(model, device) {
    const ids = model.measured_device_ids || [];
    const here = !!device && ids.indexOf(device.id) !== -1;
    if (here) return 'measured';
    if (model.tier === 'measured' || model.tier === 'candidate') return 'partial';
    return 'inferred';
  }

  /**
   * Tüm katalog için sıralı sonuç.
   * Sığanlar önce, sonra marj; sığmayanlar bağlamıyla birlikte döner (gizlenmez).
   */
  function solve(models, device, opts) {
    const evals = models.map(m => evaluate(m, device, opts));
    const fits = evals.filter(e => e.fits === true)
      .sort((a, b) => (b.budget.headroomFrac - a.budget.headroomFrac) || ((b.model.params_b || 0) - (a.model.params_b || 0)));
    const misses = evals.filter(e => e.fits === false)
      .sort((a, b) => (a.budget ? a.budget.headroomMiB : 0) - (b.budget ? b.budget.headroomMiB : 0));
    const noData = evals.filter(e => e.fits === null);
    return { fits, misses, noData, device, ctx: opts.ctx || GOAL_CTX[opts.goal] || 4096 };
  }

  /** GPU adından katalog kaydı. Varyant/belirsizlik bilgisini korur. */
  function resolveGpu(name, catalog) {
    if (!name) return { matched: null, confidence: 'none' };
    const n = name.toUpperCase().replace(/\s+/g, ' ');
    // Laptop önce: masaüstü kaydına yanlış eşleşmeyi engeller
    for (const lo of catalog.laptop_overrides || []) {
      if (n.includes(lo.match.toUpperCase()) && n.includes(lo.suffix.toUpperCase())) {
        return {
          matched: { id: lo.match + ' Laptop', vramGb: lo.vram_gb, unified: false, laptop: true },
          confidence: 'inferred',
          note: 'Dizüstü sürümü: masaüstüyle aynı adda farklı VRAM.'
        };
      }
    }
    let best = null;
    for (const e of catalog.entries) {
      if (n.includes(e.match.toUpperCase())) {
        if (!best || e.match.length > best.match.length) best = e;
      }
    }
    if (!best) return { matched: null, confidence: 'none' };
    return {
      matched: {
        id: best.id,
        vramGb: best.vram_gb,
        vramVariants: best.vram_variants || null,
        bandwidthGbs: best.bandwidth_gbs,
        arch: best.arch,
        sm: best.sm,
        unified: !!best.unified,
        backend: best.backend || 'cuda',
        displayActive: true
      },
      confidence: 'inferred',
      ambiguous: !!(best.vram_variants && best.vram_variants.length > 1)
    };
  }

  return {
    CAL, GOAL_CTX, PRIORITY,
    kvBytes, budget, speed, risks, evaluate, solve, resolveGpu, confidenceFor,
    mib, gib
  };
});
