/* Lokum Core - tarayici olcum probu
 *
 * Amac: ziyaretcinin kendi cihazinda, o cihazin tarayicisindan OLCULMUS bir
 * bellek bant genisligi sayisi uretmek. Model indirmez, bayt gondermez, sunucu
 * istemez. Olculen sey cihazin bellek yolu; LLM hizi degil.
 *
 * Kademeli motor secimi (telefonda/Mac'te de sonuc uretsin diye):
 *   1. webgpu  - tam GPU erisimi varsa depolama-bagli kopya + salt-okuma problari
 *   2. webgl2  - WebGPU yoksa (iOS Safari, Firefox) doku okuma/yazma problari
 *   3. cpu     - hicbiri yoksa tek cekirdek bellek kopyasi
 *
 * Durustluk kurallari:
 *   - Sayi "TARAYICI OLCUMU"dur; llama.cpp/CUDA OLCUM kartiyla ayni satira
 *     asla konmaz (tarayici motoru masaustunde native'in ~%24-31'i).
 *   - Motor, renderer/metot ve reps ekranda gorunur; hangisinin olctugu bilinir.
 *   - Olcum 3 tekrarin medyani; isitma tekrari medyana girmez.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.LokumProbe = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const MIB = 1048576;
  const REPS = 3;
  const WARMUP = 1;

  function median(values) {
    const v = values.filter((x) => Number.isFinite(x)).slice().sort((a, b) => a - b);
    if (!v.length) return null;
    const mid = Math.floor(v.length / 2);
    return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
  }

  /** Bayt/s -> GB/s (ondalik birim, uretici tanimi; MiB/s degil). */
  function toGbps(bytes, ms) {
    if (!Number.isFinite(bytes) || !Number.isFinite(ms) || ms <= 0) return null;
    return (bytes / (ms / 1000)) / 1e9;
  }

  /** Cihaz bellegi kucukse tamponu kucult; iOS'ta proses basina ~1.5 GB tavan var. */
  function pickBufferMiB(env, capMiB) {
    const mem = Number(env.deviceMemory);
    const hard = Math.min(capMiB, 64);
    if (Number.isFinite(mem) && mem > 0) {
      return Math.max(8, Math.min(hard, Math.floor(mem * 4)));
    }
    return Math.max(8, Math.min(hard, 32));
  }

  /** Ortam hangi motoru olcebilir? (test edilebilir saf fonksiyon) */
  function chooseEngine(env) {
    if (!env || typeof env !== 'object') return 'none';
    if (env.isSecureContext === false) return 'none';
    if (env.gpu && typeof env.gpu.requestAdapter === 'function') return 'webgpu';
    if (env.canvases && env.canvases.webgl2) return 'webgl2';
    if (env.hasFloatArray) return 'cpu';
    return 'none';
  }

  /** Orjami yokla - tarayici nesnelerine tek temas noktasi. */
  async function probeEnv(doc) {
    const d = doc || (typeof document !== 'undefined' ? document : null);
    const nav = typeof navigator !== 'undefined' ? navigator : {};
    const env = {
      gpu: (typeof navigator !== 'undefined' && navigator.gpu) ? navigator.gpu : null,
      isSecureContext: (typeof isSecureContext !== 'undefined') ? isSecureContext : true,
      hasFloatArray: typeof Float32Array === 'function',
      deviceMemory: nav.deviceMemory,
      cores: nav.hardwareConcurrency,
      platform: (nav.userAgentData && nav.userAgentData.platform) || nav.platform,
      saveData: !!(nav.connection && nav.connection.saveData),
      effectiveType: nav.connection && nav.connection.effectiveType,
      crossOriginIsolated: (typeof crossOriginIsolated !== 'undefined') ? crossOriginIsolated : false,
      ua: nav.userAgent || '',
      canvases: {}
    };
    if (d && d.createElement) {
      const c = d.createElement('canvas');
      try { env.canvases.webgl2 = !!(c.getContext && c.getContext('webgl2')); } catch (e) { env.canvases.webgl2 = false; }
    }
    return env;
  }

  /* ---------- 1. WebGPU ---------- */

  const WGSL = {
    copy: [
      '@group(0) @binding(0) var<storage, read> src: array<f32>;',
      '@group(0) @binding(1) var<storage, read_write> dst: array<f32>;',
      '@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) gid: vec3<u32>) {',
      '  let i = gid.x;',
      '  if (i >= arrayLength(&src)) { return; }',
      '  dst[i] = src[i];',
      '}'].join('\n'),
    read: [
      '@group(0) @binding(0) var<storage, read> src: array<f32>;',
      '@group(0) @binding(1) var<storage, read_write> out: array<atomic<u32>>;',
      '@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) gid: vec3<u32>) {',
      '  let i = gid.x;',
      '  if (i >= arrayLength(&src)) { return; }',
      '  let v = u32(src[i] * 1024.0);',
      '  atomicAdd(&out[0], v & 65535u);',
      '}'].join('\n')
  };

  async function gpuPass(device, code, srcBuf, dstBuf, count) {
    const mod = device.createShaderModule({ code });
    const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module: mod, entryPoint: 'main' } });
    const bind = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: srcBuf } }, { binding: 1, resource: { buffer: dstBuf } }]
    });
    const enc = device.createCommandEncoder();
    const pass = enc.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bind);
    pass.dispatchWorkgroups(Math.ceil(count / 64));
    pass.end();
    device.queue.submit([enc.finish()]);
    await device.queue.onSubmittedWorkDone();
    mod.destroy();
  }

  async function runWebGPU(mib, onProgress) {
    if (typeof navigator === 'undefined' || !navigator.gpu) throw new Error('navigator.gpu yok');
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) throw new Error('adaptor yok');
    let info = {};
    try {
      info = adapter.requestAdapterInfo ? await adapter.requestAdapterInfo() : (adapter.info || {});
    } catch (e) { /* bazi yapilandirmalarda reddeder */ }
    const device = await adapter.requestDevice();
    const cap = mib * MIB;
    const usable = Math.floor((Math.min(device.limits.maxBufferSize || cap, cap, (device.limits.maxStorageBufferBindingSize || cap)) / 4) * 4);
    if (usable < 4 * MIB) throw new Error('tampon cok kucuk');
    const bytes = usable;
    const count = bytes / 4;
    const src = device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    const dst = device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
    const seed = new Float32Array(Math.min(count, 1 << 18));
    seed.fill(0.5);
    device.queue.writeBuffer(src, 0, seed);

    const results = { copy: [], read: [] };
    try {
      for (let i = 0; i < WARMUP + REPS; i++) {
        let t = performance.now();
        await gpuPass(device, WGSL.copy, src, dst, count);
        let ms = performance.now() - t;
        let g = toGbps(bytes * 2, ms);
        if (i >= WARMUP) results.copy.push(g);
        if (onProgress) onProgress({ phase: 'webgpu-copy', rep: i, gbps: g });

        t = performance.now();
        await gpuPass(device, WGSL.read, src, dst, count);
        ms = performance.now() - t;
        g = toGbps(bytes, ms);
        if (i >= WARMUP) results.read.push(g);
        if (onProgress) onProgress({ phase: 'webgpu-read', rep: i, gbps: g });
      }
    } finally {
      try { src.destroy(); } catch (e) { /* destroy edilemedi */ }
      try { dst.destroy(); } catch (e) { /* destroy edilemedi */ }
      try { device.destroy(); } catch (e) { /* zaten kapali */ }
    }
    const copyGbps = median(results.copy);
    const readGbps = median(results.read);
    const best = Math.max(copyGbps || 0, readGbps || 0);
    return {
      engine: 'webgpu',
      method: 'compute kopya (oku+yaz) ve salt-okuma',
      bufferMiB: Math.round(bytes / MIB),
      copyGbps,
      readGbps,
      bandwidthGbs: best || null,
      reps: results,
      renderer: [info.vendor, info.architecture, info.device, info.description].filter(Boolean).join(' ') || 'bilinmeyen adaptor',
      backend: info.backend || 'bilinmiyor'
    };
  }
  /* ---------- 2. WebGL2 ---------- */

  async function runWebGL2(doc, mib, onProgress) {
    if (!doc || !doc.createElement) throw new Error('document yok');
    const c = doc.createElement('canvas');
    c.width = 16; c.height = 16;
    let gl = null;
    try {
      gl = c.getContext('webgl2', { antialias: false, depth: false, stencil: false, powerPreference: 'high-performance' });
    } catch (e) { gl = null; }
    if (!gl) throw new Error('webgl2 yok');
    const floatOk = !!(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'));
    const internal = floatOk ? gl.RGBA32F : gl.RGBA8;
    const type = floatOk ? gl.FLOAT : gl.UNSIGNED_BYTE;
    const bpp = floatOk ? 16 : 4;
    const PASSES = 4;

    const side = Math.max(512, Math.floor(Math.sqrt((mib * MIB) / bpp / 2)) & ~127);
    const texBytes = side * side * bpp;

    function makeTex() {
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, internal, side, side, 0, gl.RGBA, type, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return t;
    }
    const srcT = makeTex();
    const dstT = makeTex();
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, dstT, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      throw new Error('framebuffer tamamlanmadi (muhtemelen RGBA' + (floatOk ? '32F' : '8') + ' desteklenmiyor)');
    }

    const vs = gl.createShader(gl.VERTEX_SHADER);
    gl.shaderSource(vs, ['#version 300 es', 'out vec2 uv;',
      'void main() {',
      '  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);',
      '  uv = p;',
      '  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);',
      '}'].join('\n'));
    gl.compileShader(vs);
    const fs = gl.createShader(gl.FRAGMENT_SHADER);
    gl.shaderSource(fs, ['#version 300 es', 'precision highp float;', 'in vec2 uv;', 'uniform sampler2D s;',
      'out vec4 o;', 'void main() { o = texture(s, uv); }'].join('\n'));
    gl.compileShader(fs);
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error('shader link hatasi');
    gl.useProgram(prog);
    gl.viewport(0, 0, side, side);
    const empty = gl.createVertexArray();
    gl.bindVertexArray(empty);

    const samples = [];
    for (let i = 0; i < WARMUP + REPS; i++) {
      const t0 = performance.now();
      for (let k = 0; k < PASSES; k++) {
        gl.bindTexture(gl.TEXTURE_2D, srcT);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
      gl.flush();
      gl.finish();
      const ms = performance.now() - t0;
      const g = toGbps(texBytes * 2 * PASSES, ms);
      if (i >= WARMUP) samples.push(g);
      if (onProgress) onProgress({ phase: 'webgl2', rep: i, gbps: g });
    }

    let renderer = '';
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    try { renderer = String(dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)); } catch (e) { renderer = ''; }
    let backend = '';
    try { backend = String(gl.getParameter(gl.VERSION)); } catch (e) { backend = ''; }
    const lose = gl.getExtension('WEBGL_lose_context');
    if (lose) lose.loseContext();

    const g2 = median(samples);
    return {
      engine: 'webgl2',
      method: 'doku kopyasi (' + (floatOk ? 'RGBA32F' : 'RGBA8') + ', ' + PASSES + ' gecis)',
      bufferMiB: Math.round((texBytes * 2) / MIB),
      copyGbps: g2,
      readGbps: null,
      bandwidthGbs: g2,
      reps: { copy: samples },
      renderer: renderer || 'bilinmeyen GPU',
      backend: backend
    };
  }

  /* ---------- 3. CPU ---------- */

  async function runCPU(mib, onProgress) {
    if (typeof Float32Array !== 'function') throw new Error('Float32Array yok');
    const count = Math.floor((mib * MIB) / 4 / 2);
    if (count < 1024) throw new Error('tampon cok kucuk');
    const src = new Float32Array(count);
    const dst = new Float32Array(count);
    src.fill(0.25);
    const samples = [];
    for (let i = 0; i < WARMUP + REPS; i++) {
      await new Promise((r) => setTimeout(r, 0));
      const t0 = performance.now();
      dst.set(src);
      const ms = performance.now() - t0;
      const g = toGbps(count * 4 * 2, ms);
      if (i >= WARMUP) samples.push(g);
      if (onProgress) onProgress({ phase: 'cpu', rep: i, gbps: g });
    }
    const g3 = median(samples);
    return {
      engine: 'cpu',
      method: 'tek cekirdek bellek kopyasi (oku+yaz)',
      bufferMiB: Math.round((count * 4 * 2) / MIB),
      copyGbps: g3,
      readGbps: null,
      bandwidthGbs: g3,
      reps: { copy: samples },
      renderer: 'CPU (GPU erisimi yoktu)',
      backend: 'Float32Array.set'
    };
  }
  /* ---------- orkestrasyon ---------- */

  function withTimeout(promise, ms, label) {
    let timer;
    const guard = new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error(label + ' zamani asardi (' + ms + 'ms)')), ms);
    });
    return Promise.race([promise, guard]).finally(() => clearTimeout(timer));
  }

  /**
   * Cihazda kullanilabilir en iyi motoru bulup olcumu yapar.
   * @param {{doc?:Document, onProgress?:Function, maxBufferMiB?:number,
   *          allowCpu?:boolean, timeoutMs?:number}} opts
   * @returns {Promise<object>} olcum raporu
   */
  async function run(opts) {
    const o = opts || {};
    const doc = o.doc || (typeof document !== 'undefined' ? document : null);
    const env = await probeEnv(doc);
    const mib = pickBufferMiB(env, o.maxBufferMiB || 64);
    const t0 = (typeof performance !== 'undefined' ? performance.now() : Date.now());
    const timeoutMs = o.timeoutMs || 15000;

    const base = {
      probeVersion: '1',
      measured: false,
      env: {
        deviceMemory: env.deviceMemory,
        cores: env.cores,
        platform: env.platform,
        saveData: env.saveData,
        effectiveType: env.effectiveType,
        crossOriginIsolated: env.crossOriginIsolated,
        ua: env.ua
      },
      notes: []
    };
    if (env.isSecureContext === false) {
      base.notes.push('Guvensiz baglam: tarayici GPU erisimini kapatti.');
    }
    if (!env.crossOriginIsolated && (env.gpu || env.canvases.webgl2)) {
      base.notes.push('crossOriginIsolated = false (GitHub Pages baslik ekleyemez); paylasimli bellek/cekirdek kullanimi kapali, CPU yolu tek cekirdek olcer.');
    }
    if (env.saveData) base.notes.push('Tarayici "veri koruma" modunda.');

    const want = chooseEngine(env);
    const order = want === 'webgpu' ? ['webgpu', 'webgl2', 'cpu']
      : want === 'webgl2' ? ['webgl2', 'cpu']
        : want === 'cpu' ? ['cpu'] : [];
    const attempts = [];

    for (const engine of order) {
      if (engine === 'cpu' && o.allowCpu === false) continue;
      try {
        let r;
        if (engine === 'webgpu') r = await withTimeout(runWebGPU(mib, o.onProgress), timeoutMs, 'WebGPU');
        else if (engine === 'webgl2') r = await withTimeout(runWebGL2(doc, mib, o.onProgress), timeoutMs, 'WebGL2');
        else r = await withTimeout(runCPU(mib, o.onProgress), timeoutMs, 'CPU');
        if (!Number.isFinite(r.bandwidthGbs) || r.bandwidthGbs <= 0) throw new Error('sayi uretilmedi');
        r.measured = true;
        r.attempts = attempts.concat(engine + ': tamam');
        r.durationMs = Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0);
        return Object.assign(base, r);
      } catch (e) {
        attempts.push(engine + ': ' + (e && e.message ? e.message : 'hata'));
      }
    }

    return Object.assign(base, {
      engine: 'none',
      measured: false,
      bandwidthGbs: null,
      copyGbps: null,
      readGbps: null,
      method: null,
      renderer: null,
      backend: null,
      attempts: attempts.length ? attempts : ['bu tarayici olcume kapali'],
      durationMs: Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0),
      notes: base.notes.concat('Olcum cikmedi: panel TESPIT/CIKARIM rozetleriyle calismaya devam eder.')
    });
  }

  /** Raporu ekranda gosterilecek alanlara indirger. */
  function summarize(report) {
    if (!report || !report.measured) return { ok: false, reason: (report && report.attempts || []).join(' / ') };
    return {
      ok: true,
      engine: report.engine,
      gbps: Math.round(report.bandwidthGbs * 10) / 10,
      copyGbps: report.copyGbps == null ? null : Math.round(report.copyGbps * 10) / 10,
      readGbps: report.readGbps == null ? null : Math.round(report.readGbps * 10) / 10,
      renderer: report.renderer,
      method: report.method,
      bufferMiB: report.bufferMiB,
      durationMs: report.durationMs
    };
  }

  return {
    run,
    probeEnv,
    chooseEngine,
    pickBufferMiB,
    summarize,
    median,
    toGbps,
    REPS,
    WARMUP
  };
});
