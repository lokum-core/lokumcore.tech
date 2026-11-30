/* Lokum Core — kanıt kartı alıcısı
 *
 * İki yol:
 *   A) Hash dönüşü: siteye #r=<base64url> ile döner (sunucuya gitmez)
 *   B) Dosya bırakma: kullanıcı lokumrun.json'u sürükler (air-gapped kurumlar)
 *
 * İkisi de aynı doğrulamadan geçer: şema, zorunlu alanlar, ölçüm tutarlılığı.
 * Doğrulanamayan kart KABUL EDİLMEZ — sahte kart enjeksiyonuna karşı.
 */
(function () {
  'use strict';

  const SCHEMA = 'lokum.proofcard/1';
  const errors = [];
  const warnings = [];

  /** Base64url → nesne. Geçersizse null. */
  function decodeHash(hash) {
    if (!hash) return null;
    const m = hash.match(/[#&]r=([A-Za-z0-9_-]+)/);
    if (!m) return null;
    try {
      const b64 = m[1].replace(/-/g, '+').replace(/_/g, '/');
      const pad = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
      const bin = atob(pad);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const json = new TextDecoder('utf-8').decode(bytes);
      return JSON.parse(json);
    } catch (e) {
      errors.push('hash çözülemedi: ' + e.message);
      return null;
    }
  }

  /** Kanıt kartı yapısal doğrulama. Döner: {ok, card, errors, warnings} */
  function verify(raw) {
    const errs = [];
    const warns = [];

    if (!raw || typeof raw !== 'object') {
      return { ok: false, errors: ['kart nesne değil'] };
    }
    const card = raw.card || raw;

    if (card.schema !== SCHEMA) {
      errs.push(`şema uyuşmuyor: ${card.schema || 'yok'} (beklenen ${SCHEMA})`);
    }
    if (!card.card_id || typeof card.card_id !== 'string' || card.card_id.length < 8) {
      errs.push('card_id geçersiz');
    }
    if (!card.created_at || isNaN(Date.parse(card.created_at))) {
      errs.push('created_at geçersiz');
    }
    if (!card.device || typeof card.device !== 'object') {
      errs.push('device eksik');
    } else {
      if (!Array.isArray(card.device.gpus)) errs.push('device.gpus dizi değil');
    }
    if (!card.verdict) errs.push('verdict eksik');
    const allowed = ['recommended', 'conditional', 'unsuitable', 'not_measured'];
    if (card.verdict && !allowed.includes(card.verdict)) {
      errs.push(`verdict bilinmeyen değer: ${card.verdict}`);
    }
    if (!['measured', 'detected_only'].includes(card.confidence)) {
      errs.push(`confidence bilinmeyen değer: ${card.confidence}`);
    }

    // Tutarlılık: measured diyorsa ölçüm alanları dolu olmalı
    if (card.confidence === 'measured') {
      const m = card.measured;
      if (!m) {
        errs.push('confidence=measured ama measured alanı yok');
      } else {
        if (typeof m.load_s !== 'number' || m.load_s < 0) {
          errs.push('measured.load_s geçersiz');
        }
        const hasSpeed = typeof m.gen_tokens_per_sec === 'number' && m.gen_tokens_per_sec > 0;
        const hasMem = typeof m.peak_vram_mib === 'number' && m.peak_vram_mib > 0;
        if (!hasSpeed && !hasMem) {
          errs.push('confidence=measured ama ne hız ne bellek ölçülmüş');
        }
        if (m.gen_tokens_per_sec != null && m.gen_tokens_per_sec > 10000) {
          warns.push('üretim hızı gerçek dışı (>10000 t/s)');
        }
        if (m.peak_vram_mib != null && m.peak_vram_mib < 16) {
          warns.push('tepe VRAM 16 MiB altında; ölçüm şüpheli');
        }
      }
    }
    // Tutarlılık: not_measured diyorsa ölçüm olmamalı
    if (card.verdict === 'not_measured' && card.measured) {
      warns.push('verdict not_measured ama measured dolu; ölçüm kullanılmadı');
    }

    // Zaman: gelecekte olamaz
    if (card.created_at) {
      const t = Date.parse(card.created_at);
      if (!isNaN(t) && t > Date.now() + 3600e3) {
        errs.push('created_at gelecekte');
      }
    }

    return { ok: errs.length === 0, card, errors: errs, warnings: warns };
  }

  /** SHA-256 — kart kimliği yeniden hesaplanabilir mi diye kontrol için. */
  async function sha256Hex(text) {
    const buf = new TextEncoder().encode(text);
    const h = await crypto.subtle.digest('SHA-256', buf);
    return Array.from(new Uint8Array(h)).map(b => b.toString(16).padStart(2, '0')).join('');
  }

  /** Kart kimliğini yeniden üret (created_at ve card_id hariç). */
  async function recomputeCardID(card) {
    if (!crypto || !crypto.subtle) return null;
    const clone = JSON.parse(JSON.stringify(card));
    delete clone.card_id;
    delete clone.created_at;
    const json = JSON.stringify(clone);
    const h = await sha256Hex(json);
    return h.slice(0, 12);
  }

  /** Dosya sürükleme — FileReader ile oku, doğrula. */
  function readFile(file) {
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => {
        try {
          resolve(JSON.parse(String(fr.result)));
        } catch (e) {
          reject(new Error('dosya JSON değil: ' + e.message));
        }
      };
      fr.onerror = () => reject(new Error('dosya okunamadı'));
      fr.readAsText(file, 'utf-8');
    });
  }

  window.LokumProof = { decodeHash, verify, readFile, recomputeCardID, SCHEMA };
})();
