/* Lokum Core — panel denetleyicisi
 * Bağımlılık: LokumSolver (js/solver.js), LokumI18n (js/i18n.js, opsiyonel)
 * Kural: çökme yok. Her hata durumu .empty ile görünür.
 */
(function () {
  'use strict';

  const T = (k) => (window.LokumI18n ? window.LokumI18n.t(k) : k);

  const state = {
    gpuCatalog: null,
    models: null,
    device: null,          // {id, vramGb, bandwidthGbs, unified, displayActive, label}
    goal: 'chat',
    ctx: 4096,
    priority: 'balanced',
    customs: {},
    gpuLabel: '',
    measuredDevices: []    // kanıt kartındaki ölçülmüş GPU'lar (tarayıcı tek kart görür)
  };

  const els = {};
  let lastRender = 0;

  /* ---------- yükleme ---------- */
  async function boot() {
    cacheEls();
    try {
      const [g, m] = await Promise.all([
        fetch('data/gpu_catalog.json', { cache: 'no-cache' }).then(r => r.json()),
        fetch('data/model_catalog.json', { cache: 'no-cache' }).then(r => r.json())
      ]);
      state.gpuCatalog = g;
      state.models = m.models || [];
    } catch (e) {
      console.error('[panel] katalog yüklenemedi', e);
      if (els.results) {
        els.results.innerHTML = '<div class="empty"><b>' + T('p.catalogFail') + '</b><br>' + T('p.catalogFailHint') + ' <code>python -m http.server</code></div>';
      }
      return;
    }

    buildGpuOptions();
    wireControls();

    // Dil değişince panel yeniden çizilmeli: kart metinleri JS'ten üretiliyor,
    // data-i18n güncellemesi onlara dokunmaz. Aksi halde EN'e geçince
    // notlar/rozetler önceki dilde kalır.
    if (window.LokumI18n && typeof window.LokumI18n.onChange === 'function') {
      window.LokumI18n.onChange(function () {
        if (!state.models) return;
        // GPU listesi de çevrilmeli (optgroup etiketleri + yer tutucu seçenek),
        // ama seçili kart kaybolmasın.
        const keep = els.gpuSelect ? els.gpuSelect.value : '';
        buildGpuOptions();
        if (els.gpuSelect && keep) els.gpuSelect.value = keep;
        render();
      });
    }

    await detectHardware();
    render();
    window.LokumPanel = { state, render, setGpu, setGoal, setCtx, setPriority };

    // Kanıt kartı geldiğinde kartları yeniden çiz: gerçek ÖLÇÜM değerleri
    // görünsün. Sözleşme: yalnız doğrulanmış, şeması tutan kart kabul edilir.
    window.__onProofAccepted = function (card) {
      if (!card || !card.measured) return;
      state.proof = card;
      applyMeasuredDevices(card);
      render();
    };

    // Yarış durumu: kanıt yuvası bizden önce çalıştıysa kartı buradan al.
    if (window.LokumProofSlot && window.LokumProofSlot.state &&
        window.LokumProofSlot.state.card) {
      window.__onProofAccepted(window.LokumProofSlot.state.card);
    }
  }

  function cacheEls() {
    const id = (s) => document.getElementById(s);
    els.gpuSelect = id('gpu-select');
    els.gpuCustom = id('gpu-custom');
    els.detectBtn = id('detect-btn');
    els.detectOut = id('detect-out');
    els.variant = id('vram-variant');
    els.variantWrap = id('vram-variant-wrap');
    els.goal = id('goal-group');
    els.ctx = id('ctx-group');
    els.priority = id('priority-group');
    els.results = id('results');
    els.device = id('device-card');
    els.proofBody = id('proof-body');
  }

  /* ---------- GPU listesi ---------- */
  function buildGpuOptions() {
    if (!els.gpuSelect) return;
    const groups = {
      'NVIDIA': [],
      'AMD': [],
      'Apple': [],
      'Sunucu / iş istasyonu': []
    };
    for (const e of state.gpuCatalog.entries) {
      const label = e.match + (e.vram_variants ? ' (' + e.vram_variants.join('/') + ' GB)' : ' (' + e.vram_gb + ' GB)');
      const opt = { id: e.id, label, entry: e };
      if (/^Apple/.test(e.match)) groups['Apple'].push(opt);
      else if (/^RX /.test(e.match)) groups['AMD'].push(opt);
      else if (/^(RTX A|L4|L40S|A100|H100)/.test(e.match)) groups['Sunucu / iş istasyonu'].push(opt);
      else groups['NVIDIA'].push(opt);
    }

    els.gpuSelect.innerHTML = '<option value="">' + T('p.selectGpu') + '</option>';
    for (const [gname, opts] of Object.entries(groups)) {
      if (!opts.length) continue;
      const og = document.createElement('optgroup');
      og.label = gname === 'Sunucu / iş istasyonu' ? T('p.groupServer') : gname;
      for (const o of opts) {
        const el = document.createElement('option');
        el.value = o.id;
        el.textContent = o.label;
        og.appendChild(el);
      }
      els.gpuSelect.appendChild(og);
    }

    const cpu = document.createElement('option');
    cpu.value = 'cpu_only';
    cpu.textContent = T('p.cpuOnly');
    els.gpuSelect.appendChild(cpu);
  }

  /* ---------- donanım algılama ---------- */
  /* ANGLE biçimi: "ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)"
   * Ham dizeyi doğrudan kullanmak vendor adına düşer ("NVIDIA"). Model adını çek. */
  const MODEL_PATTERNS = [
    /(?:NVIDIA\s+)?(GeForce\s+(?:RTX|GTX|MX)\s+[A-Z0-9 ]+?(?=\s+(?:Direct3D|OpenGL|D3D|Laptop|Super|Ti|$)))/i,
    /(GeForce\s+(?:RTX|GTX)\s+\d{3,4}(?:\s+(?:Ti|SUPER|Super))?(?:\s+Laptop(?:\s+GPU)?)?)/i,
    /(Radeon\s+(?:RX\s+)?\d{3,4}(?:\s*(?:XTX|XT|GRE|M))?(?:\s+M)?)/i,
    /(Apple\s+M\d(?:\s+(?:Pro|Max|Ultra))?)/i,
    /(Intel\s+(?:Arc|Iris|UHD)[A-Za-z0-9 ]*)/i,
    /(RTX\s+A\d{4}|L40S|L4\b|A100|H100)/i
  ];

  function extractModel(raw) {
    if (!raw) return null;
    for (const re of MODEL_PATTERNS) {
      const m = String(raw).match(re);
      if (m) return m[1].replace(/\s+/g, ' ').trim().replace(/\s+(Direct3D|OpenGL|D3D)$/i, '');
    }
    return null;
  }

  async function detectGpuName() {
    // 1) WebGL UNMASKED_RENDERER — tam kart adı burada ("NVIDIA GeForce RTX 3060")
    try {
      const c = document.createElement('canvas');
      const gl = c.getContext('webgl2') || c.getContext('webgl');
      if (gl) {
        const ext = gl.getExtension('WEBGL_debug_renderer_info');
        if (ext) {
          const raw = gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || '';
          const model = extractModel(raw);
          if (model) return { name: model, via: 'WebGL', raw, parsed: true };
        }
      }
    } catch (e) { /* düş */ }

    // 2) WebGPU — çoğu tarayıcı yalnız vendor+architecture verir, VRAM yok
    try {
      if (navigator.gpu) {
        const adapter = await navigator.gpu.requestAdapter();
        if (adapter && adapter.info) {
          const i = adapter.info;
          const name = [i.vendor, i.architecture, i.device].filter(Boolean).join(' ');
          if (name) return { name, via: 'WebGPU', parsed: false, note: 'WebGPU yalnız satıcı/mimari verir; kart adı yok.' };
        }
      }
    } catch (e) { /* düş */ }

    return null;
  }

  async function detectHardware() {
    const det = await detectGpuName();
    const mem = navigator.deviceMemory || 0;
    const cores = navigator.hardwareConcurrency || 0;

    state.detected = det;
    state.sysMem = mem;
    state.cores = cores;

    if (els.detectOut) {
      const bits = [];
      if (det) bits.push('<span class="tier tier--inferred">' + det.via + '</span> ' + esc(det.name));
      else bits.push('<span class="tier tier--unknown">' + T('c.gpuUnknown') + '</span>');
      bits.push('<span class="muted">' + T('p.ramApprox') + ' ' + (mem ? '≥' + mem + ' GB' : '?') + ' • ' + (cores || '?') + ' ' + T('p.cores') + '</span>');
      els.detectOut.innerHTML = bits.join(' ');
    }

    // katalogda eşleşme var mı, varsa seç
    if (det && state.gpuCatalog) {
      const res = window.LokumSolver.resolveGpu(det.name, state.gpuCatalog);
      if (res.matched && res.matched.id) {
        const optId = res.matched.id;
        if (els.gpuSelect && els.gpuSelect.querySelector('option[value="' + CSS.escape(optId) + '"]')) {
          els.gpuSelect.value = optId;
          setGpuById(optId);
          return;
        }
      }
      // eşleşme yok → serbest metin
      if (els.gpuCustom && !els.gpuCustom.value) els.gpuCustom.value = det.name;
      setGpuFromName(det.name);
    } else if (els.gpuCustom) {
      els.gpuCustom.value = det ? det.name : '';
    }
  }

  /* Kanıt kartı, tarayıcının GÖREMEDİĞİ kartları taşır (WebGL/WebGPU tek adaptör
   * verir). Bu yüzden ölçülmüş cihaz listesi karttan alınır.
   * KURAL: VRAM'ler ASLA toplanmaz — çoklu GPU'da bellek lineer bölünmez,
   * "12+8=20 GB" iddiası savunulamaz; kartlar ayrı satırdır. */
  function applyMeasuredDevices(card) {
    const gpus = card && card.device && Array.isArray(card.device.gpus) ? card.device.gpus : [];
    state.measuredDevices = gpus
      .map(g => ({
        index: g.index,
        name: String(g.name || '').trim(),
        vramGb: g.vram_total_mib ? Math.round(g.vram_total_mib / 1024) : null,
        source: g.source || 'measured'
      }))
      .filter(g => g.name);

    // Seçimi ölçülen makinenin ilk TANINAN kartına çevir; tanınmayan kart
    // nötr varsayımla sonucu bozmasın. Katalog seçeneği varsa setGpuById ile
    // gidelim ki etiket insanca okunsun ("NVIDIA GeForce RTX 3060 (12 GB)").
    if (!state.gpuCatalog) return;
    for (const g of state.measuredDevices) {
      const res = window.LokumSolver.resolveGpu(g.name, state.gpuCatalog);
      if (!res || !res.matched || !res.matched.id) continue;
      const opt = els.gpuSelect &&
        els.gpuSelect.querySelector('option[value="' + CSS.escape(res.matched.id) + '"]');
      if (opt) {
        els.gpuSelect.value = res.matched.id;
        setGpuById(res.matched.id);
      } else {
        if (els.gpuCustom) els.gpuCustom.value = g.name;
        setGpuFromName(g.name);
      }
      break;
    }
  }

  /* CPU-only: VRAM yok, bütçe sistem belleğinden gelir.
   * navigator.deviceMemory Chrome'da 8'de tavanlı ve üsteldi yuvarlanmış,
   * bu yüzden gerçek RAM yerine AÇIK BİR VARSAYIM kullanılır ve öyle etiketlenir. */
  const CPU_RAM_ASSUMED_GB = 16;

  /* ---------- seçim ---------- */
  function setGpuById(id) {
    if (id === 'cpu_only') {
      const cpu = state.gpuCatalog.cpu_only;
      state.device = {
        id: 'cpu_only',
        vramGb: CPU_RAM_ASSUMED_GB,
        ramAssumed: true,
        bandwidthGbs: cpu.bandwidth_gbs.ddr4,
        unified: true,
        displayActive: false,
        backend: 'ggml-cpu',
        label: T('p.cpuOnly'),
        cpuOnly: true
      };
      state.gpuLabel = T('p.cpuOnly');
      hideVariant();
      return;
    }
    const e = state.gpuCatalog.entries.find(x => x.id === id);
    if (!e) return;
    state.gpuLabel = e.match + (e.vram_variants ? ' (' + e.vram_variants.join('/') + ' GB)' : ' (' + e.vram_gb + ' GB)');
    state.device = {
      id: e.id,
      vramGb: e.vram_gb,
      bandwidthGbs: e.bandwidth_gbs,
      unified: !!e.unified,
      displayActive: !e.unified,
      backend: e.backend || 'cuda',
      arch: e.arch,
      sm: e.sm,
      label: e.match
    };
    if (e.vram_variants && e.vram_variants.length > 1) showVariant(e.vram_variants);
    else hideVariant();
  }

  function setGpuFromName(name) {
    if (!name || !state.gpuCatalog) {
      state.device = null;
      return;
    }
    const res = window.LokumSolver.resolveGpu(name, state.gpuCatalog);
    if (res.matched) {
      state.device = Object.assign({ id: res.matched.id, label: res.matched.id }, res.matched);
      if (res.matched.vramVariants && res.matched.vramVariants.length > 1) showVariant(res.matched.vramVariants);
      else hideVariant();
      state.gpuLabel = name;
    } else {
      // tanınmadı → nötr varsayım, açıkça işaretli
      state.device = {
        id: 'unknown', vramGb: 8, bandwidthGbs: 400, unified: false,
        displayActive: true, backend: 'cuda', label: name, unrecognized: true
      };
      state.gpuLabel = name;
      hideVariant();
    }
  }

  function showVariant(variants) {
    if (!els.variantWrap || !els.variant) return;
    els.variantWrap.hidden = false;
    els.variant.innerHTML = variants
      .filter(v => v != null)
      .map(v => '<button type="button" data-vram="' + v + '" aria-pressed="' + (v === state.device.vramGb) + '">' + v + ' GB</button>')
      .join('');
  }

  function hideVariant() {
    if (els.variantWrap) els.variantWrap.hidden = true;
  }

  function setGpu(idOrName) {
    if (idOrName === 'cpu_only') return setGpuById(idOrName);
    if (state.gpuCatalog.entries.some(e => e.id === idOrName)) return setGpuById(idOrName);
    return setGpuFromName(idOrName);
  }

  function setGoal(g) { state.goal = g; state.ctx = window.LokumSolver.GOAL_CTX[g] || 4096; syncCtxButtons(); }
  function setCtx(c) { state.ctx = Number(c); }
  function setPriority(p) { state.priority = p; }

  /* ---------- kontroller ---------- */
  function wireControls() {
    if (els.gpuSelect) {
      els.gpuSelect.addEventListener('change', function () {
        if (!this.value) return;
        if (els.gpuCustom) els.gpuCustom.value = '';
        setGpu(this.value);
        render();
      });
    }

    if (els.gpuCustom) {
      let deb;
      els.gpuCustom.addEventListener('input', function () {
        clearTimeout(deb);
        const v = this.value.trim();
        deb = setTimeout(function () {
          if (!v) return;
          if (els.gpuSelect) els.gpuSelect.value = '';
          setGpuFromName(v);
          render();
        }, 260);
      });
    }

    if (els.detectBtn) {
      els.detectBtn.addEventListener('click', async function () {
        els.detectBtn.disabled = true;
        await detectHardware();
        els.detectBtn.disabled = false;
        render();
      });
    }

    if (els.variant) {
      els.variant.addEventListener('click', function (e) {
        const b = e.target.closest('button[data-vram]');
        if (!b || !state.device) return;
        state.device.vramGb = Number(b.dataset.vram);
        render();
      });
    }

    bindGroup(els.goal, 'goal', function (v) {
      setGoal(v);
      render();
    });

    bindGroup(els.ctx, 'ctx', function (v) {
      setCtx(v);
      render();
    });

    bindGroup(els.priority, 'priority', function (v) {
      setPriority(v);
      render();
    });
  }

  function bindGroup(group, attr, cb) {
    if (!group) return;
    // Üç grupta iki farklı yazım var: goal/priority düz attribute (goal="chat"),
    // ctx ise data- önekli (data-ctx="4096"). İkisini de kabul et.
    group.addEventListener('click', function (e) {
      const b = e.target.closest('button[' + attr + ']') ||
                e.target.closest('button[data-' + attr + ']');
      if (!b) return;
      group.querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', 'false'));
      b.setAttribute('aria-pressed', 'true');
      const v = b.getAttribute(attr) || b.getAttribute('data-' + attr);
      if (v != null) cb(v);
    });
  }

  function syncCtxButtons() {
    document.querySelectorAll('#ctx-group button[data-ctx]').forEach(function (b) {
      b.setAttribute('aria-pressed', String(Number(b.dataset.ctx) === state.ctx));
    });
  }

  /* ---------- render ---------- */
  function render() {
    lastRender = Date.now();
    renderDevice();
    renderResults();
    renderProof();
  }

  function renderDevice() {
    if (!els.device) return;
    const d = state.device;
    if (!d) {
      els.device.innerHTML = '<div class="empty">' + T('r.noGpu') + '</div>';
      return;
    }
    const rows = [];
    // Ölçülmüş kartlar önce gelir: kanıt kartı, tarayıcının göremediği
    // ikinci/üçüncü kartı da taşır. Her kart AYRI satır, toplam VRAM yazılmaz.
    for (const g of state.measuredDevices) {
      rows.push('<div class="row"><dt>GPU ' + esc(g.index == null ? '·' : String(g.index)) +
        '</dt><dd>' + esc(g.name) + (g.vramGb ? ' · ' + g.vramGb + ' GB' : '') + '</dd>' +
        '<span class="tier tier--measured">' + T('tier.measured') + '</span></div>');
    }
    // CPU-only etiketi seçim anında sabitlenmesin; dil değişince güncellensin.
    const devLabel = d.cpuOnly ? T('p.cpuOnly') : (d.label || state.gpuLabel);
    rows.push(row('c.gpu', esc(devLabel), d.unrecognized ? 'tier--none' : 'tier--inferred', T(d.unrecognized ? 'tier.none' : 'tier.inferred')));
    if (d.cpuOnly) {
      rows.push(row('c.vram', d.vramGb + ' GB <span class="note">' + T('p.ramAssumed') + '</span>', 'tier--estimate', T('tier.estimate')));
    } else {
      rows.push(row('c.vram', (d.vramGb || 0) + ' GB' + (d.unified ? ' · ' + T('p.unified') : ''), 'tier--inferred', T('tier.inferred')));
    }
    if (d.arch) rows.push(row('c.arch', d.arch + (d.sm ? ' · sm_' + String(d.sm).replace('.', '') : '') + ' · ' + (d.backend || 'cuda'), 'tier--inferred', T('tier.inferred')));
    if (d.bandwidthGbs) rows.push(row('c.bandwidth', d.bandwidthGbs + ' GB/s', 'tier--inferred', T('tier.inferred')));

    if (state.detected) {
      rows.push(row('c.detected', esc(state.detected.name) + '<span class="note">' + state.detected.via + '</span>', 'tier--measured', T('tier.measured')));
    }
    if (state.cores) rows.push(row('c.sysmem', state.cores + ' ' + T('p.cores') + ' · ' + T('p.ramApprox') + ' ' + (state.sysMem ? '≥' + state.sysMem + ' GB' : '—'), 'tier--measured', T('tier.measured')));

    els.device.innerHTML =
      '<p class="card-label">' + T('c.device') + '</p><dl class="rows">' + rows.join('') + '</dl>' +
      (d.unrecognized ? '<div class="empty" style="margin-top:12px">' + T('p.unknownGpu') + '</div>' : '');
  }

  function row(k, v, tierClass, tierText) {
    return '<div class="row"><dt>' + T(k) + '</dt><dd>' + v + '</dd>' +
      '<span class="tier ' + tierClass + '">' + tierText + '</span></div>';
  }

  function renderResults() {
    if (!els.results) return;
    const d = state.device;
    // CPU-only modunda vramGb = varsayılan RAM; bu yüzden yalnız d yokluğuna bak.
    if (!d || !(d.vramGb > 0)) {
      els.results.innerHTML = '<div class="empty">' + T('r.noGpu') + '</div>';
      return;
    }

    const res = window.LokumSolver.solve(state.models, d, {
      goal: state.goal,
      ctx: state.ctx,
      priority: state.priority
    });

    const parts = [];

    if (res.fits.length) {
      parts.push('<p class="results-head"><span>' + T('r.fits') + '</span><span class="count">' + res.fits.length + '</span></p>');
      parts.push('<div class="results">' + res.fits.map(cardFor).join('') + '</div>');
    }

    if (res.misses.length) {
      parts.push('<p class="results-head" style="margin-top:22px"><span>' + T('r.misses') + '</span><span class="count">' + res.misses.length + '</span></p>');
      parts.push('<div class="results">' + res.misses.map(cardFor).join('') + '</div>');
    }

    if (res.noData.length) {
      parts.push('<p class="results-head" style="margin-top:22px"><span>' + T('r.nodata') + '</span><span class="count">' + res.noData.length + '</span></p>');
      parts.push('<div class="results">' + res.noData.map(cardFor).join('') + '</div>');
    }

    if (!parts.length) parts.push('<div class="empty">' + T('r.empty') + '</div>');

    els.results.innerHTML = parts.join('');
  }

  function cardFor(e) {
    const m = e.model;
    const b = e.budget;
    const verdict = e.verdict || 'unsuitable';
    const tierKey = 'tier.' + (e.confidence || 'none');
    const tierClass = 'tier--' + (e.confidence || 'none');

    // Kanıt kartı geldiyse ve bu model/cihazla eşleşiyorsa gerçek sayıları göster.
    const pf = state.proof;
    const proofMatch = pf && pf.measured && m.file &&
      ((pf.model && pf.model.file === m.file) ||
        (pf.model && pf.model.name && pf.model.name === m.name));
    // Kanıt kartı bu modeli bu cihazda ölçtüyse rozet ÖLÇÜM'e yükselir.
    const effConfidence = proofMatch ? 'measured' : (e.confidence || 'none');
    const effTierKey = 'tier.' + effConfidence;
    const effTierClass = 'tier--' + effConfidence;

    const stats = [];
    if (proofMatch) {
      const pm = pf.measured;
      stats.push('ctx <b>' + (pf.params ? pf.params.ctx : '?') + '</b>');
      if (pm.peak_vram_mib) stats.push(T('proof.peak') + ' <b>' + Math.round(pm.peak_vram_mib) + ' MiB</b>');
      if (pm.gen_tokens_per_sec) stats.push(T('proof.speed') + ' <b>' + pm.gen_tokens_per_sec.toFixed(1) + ' ' + T('r.tok') + '</b>');
      if (pm.power_decode_avg_w) stats.push(T('proof.power') + ' <b>' + pm.power_decode_avg_w.toFixed(0) + ' W</b>');
      if (pm.load_s) stats.push(T('proof.load') + ' <b>' + pm.load_s.toFixed(1) + ' s</b>');
    } else if (b) {
      stats.push(T('r.kv') + ' <b>' + b.kvK + '/' + b.kvV + '</b>');
      stats.push(T('r.kv') + ' <b>' + fmt(b.kvMiB, 'MiB') + '</b>');
      stats.push(T('r.weights') + ' <b>' + (b.weightsMiB / 1024).toFixed(2) + ' GiB</b>');
      if (b.fits) stats.push(T('r.headroom') + ' <b>' + fmt(b.headroomMiB, 'MiB') + '</b>');
      else stats.push(T('r.need') + ' <b>' + fmt(-b.headroomMiB, 'MiB') + '</b>');
    }
    if (!proofMatch && e.speed) {
      stats.push(T('r.speed') + ' <b>' + e.speed.low.toFixed(0) + '–' + e.speed.high.toFixed(0) + ' ' + T('r.tok') + '</b>');
    }

    let meter = '';
    if (b && b.usableMiB > 0) {
      const pct = Math.max(0, Math.min(100, (b.peakMiB / b.usableMiB) * 100));
      meter =
        '<div class="meter"><i data-level="' + verdict + '" style="width:' + pct.toFixed(1) + '%"></i></div>' +
        '<div class="meter-label"><span>' + T('r.budget') + ' ' + b.peakMiB.toFixed(0) + ' / ' + b.usableMiB.toFixed(0) + ' MiB</span><span>' + pct.toFixed(0) + '%</span></div>';
    }

    const risks = (e.risks || []).map(function (r) {
      const txt = r.textKey ? fill(T(r.textKey), r.textParams) : esc(r.text);
      return '<li data-sev="' + r.severity + '"><span class="rtag" data-measured="' + !!r.measured + '">' + r.severity + '</span><span>' + txt + '</span></li>';
    }).join('');

    // Ölçüm notu: bu cihazda mı, başka cihazda mı — ayrımı açık yaz.
    let measuredOn = (m.measured_on && m.measured_on.length)
      ? '<span class="note">' +
        T(e.confidence === 'measured' ? 'r.measuredOn' : 'r.measuredOnOther') + ' ' +
        esc(m.measured_on.join(', ')) + '</span>'
      : '';
    // Katalog notu (ör. lab derlemesi açıklaması) — kullanıcı neye baktığını bilsin.
    if (m.noteKey) {
      measuredOn += '<span class="note">' + esc(T(m.noteKey)) + '</span>';
    }

    const speedTag = e.speed ? ' <span class="tier tier--estimate">' + T('tier.estimate') + '</span>' : '';

    return '' +
      '<article class="mcard' + (e.fits === false ? ' mcard--miss' : '') + '">' +
        '<div class="mcard-top">' +
          '<h3 class="mcard-name">' + esc(m.name || m.id) + '<small>' + esc(m.quant || '') + ' · ' + (m.file_gib || '?') + ' GiB' + (m.params_b ? ' · ' + m.params_b + 'B' : '') + '</small></h3>' +
          '<div class="mcard-badges">' +
            '<span class="verdict verdict--' + verdict + '">' + T('v.' + verdict) + '</span>' +
            '<span class="tier ' + effTierClass + '">' + T(effTierKey) + '</span>' +
          '</div>' +
        '</div>' +
        '<div class="mcard-stats">' + stats.join('<span>·</span>') + speedTag + '</div>' +
        measuredOn +
        meter +
        (risks ? '<ul class="risks">' + risks + '</ul>' : '') +
      '</article>';
  }

  function fmt(mib, unit) {
    if (!Number.isFinite(mib)) return '—';
    if (Math.abs(mib) >= 1024) return (mib / 1024).toFixed(2) + ' GiB';
    return mib.toFixed(1) + ' ' + unit;
  }

  /* ---------- yöntem tablosu ---------- */
  let proofCache = null;

  async function renderProof() {
    if (!els.proofBody || proofCache === null) {
      if (proofCache === null) {
        try {
          proofCache = await fetch('data/measured_runs.json', { cache: 'no-cache' }).then(r => r.json());
        } catch (e) {
          proofCache = [];
        }
      }
    }
    if (!els.proofBody) return;
    if (!proofCache.length) {
      els.proofBody.innerHTML = '<tr><td colspan="7" class="muted">' + T('p.fixtureFail') + '</td></tr>';
      return;
    }
    els.proofBody.innerHTML = proofCache.map(function (r) {
      const b = window.LokumSolver.budget(r.model, r.device, Object.assign({}, r.cfg, { osReserveMiB: r.measured.os_reserve_mib }));
      const delta = b.peakMiB - r.measured.peak_mib;
      const ok = Math.abs(delta) < 0.1;
      return '<tr>' +
        '<td>' + esc(r.run_id) + '</td>' +
        '<td>' + esc(r.model_id) + '</td>' +
        '<td>' + r.cfg.kvK + '/' + r.cfg.kvV + '</td>' +
        '<td>' + r.measured.kv_mib.toFixed(1) + ' MiB</td>' +
        '<td>' + r.measured.peak_mib.toFixed(1) + ' MiB</td>' +
        '<td>' + r.measured.gen_ts.toFixed(1) + ' t/s</td>' +
        '<td class="' + (ok ? '' : 'muted') + '">' + (ok ? '0.00' : delta.toFixed(2)) + '</td>' +
        '</tr>';
    }).join('');
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /** {ad} yer tutucularını doldurur ve HTML kaçışı uygular. */
  function fill(tpl, params) {
    let out = esc(tpl);
    if (!params) return out;
    Object.keys(params).forEach(function (k) {
      out = out.split('{' + k + '}').join(esc(String(params[k])));
    });
    return out;
  }

  /* ---------- başlat ---------- */
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
