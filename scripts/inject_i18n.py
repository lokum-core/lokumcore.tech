"""index.html'e data-i18n enjekte eder ve eksik sozluk anahtarlarini raporlar.

Yaklasim: TR metni birebir aranir, kapsayici etikete attribute eklenir.
Coklu node (h2 + <br> + <span>) icin data-i18n-html kullanilir.
Idempotent: zaten data-i18n tasiyan elemana dokunmaz.

Calistir: python scripts/inject_i18n.py
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
HTML = ROOT / "index.html"
STRINGS = ROOT / "i18n/strings.json"

# (anahtar, TR metin birebir, EN ceviri, mod)  mod: "text" | "html"
PAIRS = [
    # hero
    ("hero.kicker", "YEREL YAPAY ZEKÂ İÇİN DONANIM FARKINDALIKLI KARAR MOTORU",
     "A HARDWARE-AWARE DECISION ENGINE FOR LOCAL AI", "text"),
    ("hero.h1", "Donanımı tanı.<br><span>Modeli seç.</span><br>Yerinde doğrula.",
     "Know the hardware.<br><span>Pick the model.</span><br>Verify on device.", "html"),
    ("hero.text",
     "Lokum Core; GPU, CPU, bellek ve çalışma koşullarını analiz ederek uygun yerel yapay zekâ modeli, kuantizasyon, bağlam uzunluğu ve CPU/GPU yük paylaşımı seçeneklerini belirlemeyi hedefler. Her öneri, kullanıcının cihazında yapılan kısa ölçümler ve tekrar üretilebilir bir kanıt kaydıyla doğrulanır.",
     "Lokum Core analyses GPU, CPU, memory and runtime conditions to determine suitable local models, quantisation, context length and CPU/GPU workload split. Every recommendation is backed by short measurements taken on the user's own device and a reproducible proof record.", "text"),
    ("hero.cta1", "Motoru keşfet <span>↓</span>", "Explore the engine <span>↓</span>", "html"),
    ("hero.cta2", "İş birliği görüşmesi <span>↗</span>", "Talk to us <span>↗</span>", "html"),
    ("hero.t1", "Kanıtlı", "Evidenced", "text"),
    ("hero.t1s", "Her önerinin ölçüm kaydı", "Every recommendation carries a record", "text"),
    ("hero.t2", "Açıklanabilir", "Explainable", "text"),
    ("hero.t2s", "Gerekçe, güven düzeyi ve risk", "Reasoning, confidence and risk", "text"),
    ("hero.t3", "Tekrar üretilebilir", "Reproducible", "text"),
    ("hero.t3s", "Model, çalışma zamanı ve profil kimliği", "Model, runtime and profile identity", "text"),

    # strip
    ("strip.1", "DONANIM PROFİLLEME", "HARDWARE PROFILING", "text"),
    ("strip.2", "MODEL SEÇİMİ", "MODEL SELECTION", "text"),
    ("strip.3", "KUANTİZASYON", "QUANTISATION", "text"),
    ("strip.4", "CPU/GPU YÜK PAYLAŞIMI", "CPU/GPU SPLIT", "text"),
    ("strip.5", "YEREL DOĞRULAMA", "LOCAL VERIFICATION", "text"),
    ("strip.6", "TÜRKÇE BAŞARIM", "TURKISH PERFORMANCE", "text"),

    # problem
    ("problem.kicker", "PROBLEM", "PROBLEM", "text"),
    ("problem.h2", "Bir modelin açılması,<br><span>doğru yatırım olduğu anlamına gelmez.</span>",
     "A model that loads<br><span>is not automatically the right investment.</span>", "html"),
    ("problem.p",
     "Yerel yapay zekâya geçmek isteyen ekipler bugün dosya boyutu, genel karşılaştırmalar ve deneme-yanılma arasında karar veriyor. Oysa gerçek sonuç; model, kuantizasyon, bağlam, çalışma zamanı ve donanımın birlikte değerlendirilmesine bağlı.",
     "Teams moving to local AI decide today between file size, generic benchmarks and trial and error. The real outcome depends on model, quantisation, context, runtime and hardware being evaluated together.", "text"),
    ("problem.c1t", "Yanlış model seçimi", "Wrong model choice", "text"),
    ("problem.c1p", "Belleğe sığan model, hedef iş yükünde yeterli hız veya kalite sunmayabilir.",
     "A model that fits in memory may not deliver enough speed or quality for the target workload.", "text"),
    ("problem.c2t", "Gereksiz donanım yatırımı", "Unnecessary hardware spend", "text"),
    ("problem.c2p", "Mevcut sistemin gerçek kapasitesi ölçülmeden pahalı yükseltmelere yönelinebilir.",
     "Expensive upgrades get bought before the real capacity of the current system is measured.", "text"),
    ("problem.c3t", "Parçalı deneme süreci", "Fragmented trial process", "text"),
    ("problem.c3p", "Model, kuantizasyon ve yük paylaşımı kararları uzman zamanını tüketir.",
     "Model, quantisation and workload-split decisions consume expert time.", "text"),
    ("problem.c4t", "Belirsiz çalışma sınırları", "Unknown operating limits", "text"),
    ("problem.c4p", "Bağlam, bellek yükü ve gecikme sınırları üretime geçildikten sonra ortaya çıkabilir.",
     "Context, memory pressure and latency limits surface only after going to production.", "text"),

    # engine
    ("engine.kicker", "HEDEFLENEN ÜRÜN AKIŞI", "TARGET PRODUCT FLOW", "text"),
    ("engine.h2", "Tarayıcıda başlar.<br>Yerel ölçümle kesinleşir.",
     "Starts in the browser.<br>Settled by local measurement.", "html"),
    ("engine.p",
     "Lokum Core iki katmanlı bir deneyim olarak tasarlanıyor: hızlı web ön değerlendirmesi ve daha kesin sonuçlar için izinli, taşınabilir yerel ölçüm aracı.",
     "Lokum Core is designed as a two-layer experience: a fast web pre-assessment and, for exact results, a portable local measurement tool that runs with consent.", "text"),
    ("engine.f1t", "Donanımı algıla", "Detect hardware", "text"),
    ("engine.f1s", "Kullanıcı girişi veya izinli sistem bilgisi", "User input or consented system data", "text"),
    ("engine.f2t", "Adayları sırala", "Rank candidates", "text"),
    ("engine.f2s", "Model • kuantizasyon • bağlam • lisans", "Model • quantisation • context • licence", "text"),
    ("engine.f3t", "Yerinde ölç", "Measure on device", "text"),
    ("engine.f3s", "Yükleme • tepe bellek • üretim hızı", "Load • peak memory • throughput", "text"),
    ("engine.f4t", "Profili üret", "Produce the profile", "text"),
    ("engine.f4s", "Öneri • risk • alternatif yapılandırma", "Recommendation • risk • alternative config", "text"),

    # evidence
    ("evidence.kicker", "ÜRÜN İLKESİ", "PRODUCT PRINCIPLE", "text"),
    ("evidence.h2", "Ölçülmeyen öneri,<br><span>doğrulanmış öneri değildir.</span>",
     "An unmeasured recommendation<br><span>is not a verified one.</span>", "html"),
    ("evidence.p",
     "Lokum Core'un ayrışması yalnızca model önermek değil; öneriyi cihaz, model dosyası ve çalışma zamanı kanıtlarıyla bağlamaktır. Sonuç, daha sonra yeniden üretilebilen bir <b>Çalıştırma Kanıt Kartı</b> olarak saklanır.",
     "What sets Lokum Core apart is not just recommending a model, but binding that recommendation to device, model-file and runtime evidence. The result is stored as a <b>Run Proof Card</b> that can be reproduced later.", "html"),
    ("evidence.cardTitle", "ÇALIŞTIRMA KANIT KARTI", "RUN PROOF CARD", "text"),
    ("evidence.cardBadge", "DOĞRULANDI", "VERIFIED", "text"),
    ("evidence.dt1", "Donanım", "Hardware", "text"),
    ("evidence.dd1", "GPU / CPU / RAM profili", "GPU / CPU / RAM profile", "text"),
    ("evidence.dt2", "Model dosyası", "Model file", "text"),
    ("evidence.dd2", "Depo • GGUF • SHA-256", "Repo • GGUF • SHA-256", "text"),
    ("evidence.dt3", "Çalışma zamanı", "Runtime", "text"),
    ("evidence.dd3", "Sürüm • arka uç • sürücü", "Version • backend • driver", "text"),
    ("evidence.dt4", "Ölçülen sonuç", "Measured result", "text"),
    ("evidence.dd4", "Tepe bellek • hız • bağlam", "Peak memory • speed • context", "text"),
    ("evidence.dt5", "Karar", "Verdict", "text"),
    ("evidence.dd5", "Önerilir • Koşullu • Uygun değil", "Recommended • Conditional • Unsuitable", "text"),
    ("evidence.confLabel", "GÜVEN DÜZEYİ", "CONFIDENCE", "text"),
    ("evidence.confValue", "Ölçülmüş", "Measured", "text"),

    # proof
    ("proof.kicker", "BUGÜNKÜ KANIT ALTYAPISI", "THE EVIDENCE BASE TODAY", "text"),
    ("proof.h2", "Sıfırdan başlamıyoruz.<br><span>Çalışan ölçüm laboratuvarını kanıt üreten ürüne dönüştürüyoruz.</span>",
     "We are not starting from zero.<br><span>We are turning a working measurement lab into a product that produces proof.</span>", "html"),
    ("proof.m1", "GPU mimarisi", "GPU architectures", "text"),
    ("proof.m1s", "Ampere ve Turing üzerinde gerçek ölçümler", "Real measurements on Ampere and Turing", "text"),
    ("proof.m2", "Yerel model sınıfı", "Local model classes", "text"),
    ("proof.m2s", "Farklı büyüklük ve bellek baskısı profilleri", "Different sizes and memory-pressure profiles", "text"),
    ("proof.m3", "Türkçe görev", "Turkish tasks", "text"),
    ("proof.m3s", "Kalibrasyon, geliştirme ve kör sınama ayrımı", "Calibration, development and blind test split", "text"),
    ("proof.m4", "Kör sınama görevi", "Blind test tasks", "text"),
    ("proof.m4s", "Geliştirme sırasında kullanılmayan ayrı bölüm", "A separate split never used during development", "text"),
    ("proof.s1", "LOW LEVEL", "LOW LEVEL", "text"),
    ("proof.s1b", "llama.cpp • GGML • GGUF • C++ • CUDA", "llama.cpp • GGML • GGUF • C++ • CUDA", "text"),
    ("proof.s2", "ÖLÇÜM", "MEASUREMENT", "text"),
    ("proof.s2b", "Bellek • hız • bağlam • CPU/GPU yük paylaşımı", "Memory • speed • context • CPU/GPU split", "text"),
    ("proof.s3", "KALİTE", "QUALITY", "text"),
    ("proof.s3b", "Türkçe görev karşılaştırması • hata sınıflandırması", "Turkish task comparison • failure taxonomy", "text"),
    ("proof.s4", "KANIT ZİNCİRİ", "PROOF CHAIN", "text"),
    ("proof.s4b", "Model kimliği • çalışma zamanı • ham ölçüm • tekrar üretilebilir profil",
     "Model identity • runtime • raw measurement • reproducible profile", "text"),

    # state
    ("state.nowKicker", "BUGÜN", "TODAY", "text"),
    ("state.nowTitle", "Çalışan teknik çekirdek", "A working technical core", "text"),
    ("state.now1", "Gerçek donanım ve model ölçümleri", "Real hardware and model measurements", "text"),
    ("state.now2", "Profil karşılaştırma ve Türkçe görev altyapısı", "Profile comparison and Turkish task infrastructure", "text"),
    ("state.now3", "Tek / çift GPU ve CPU yük paylaşımı deneyleri", "Single / dual GPU and CPU split experiments", "text"),
    ("state.now4", "Tekrar üretilebilir raporlama", "Reproducible reporting", "text"),
    ("state.nextKicker", "ÜRÜNLEŞTİRME HEDEFİ", "PRODUCTISATION TARGET", "text"),
    ("state.nextTitle", "Kurumsal karar motoru", "Enterprise decision engine", "text"),
    ("state.next1", "Tarayıcı tabanlı ön değerlendirme", "Browser-based pre-assessment", "text"),
    ("state.next2", "Taşınabilir yerel ölçüm aracı", "Portable local measurement tool", "text"),
    ("state.next3", "Canlı model ve donanım kataloğu", "Living model and hardware catalogue", "text"),
    ("state.next4", "SDK, kanıt kartı ve filo uyumluluk matrisi", "SDK, proof card and fleet compatibility matrix", "text"),

    # market
    ("market.kicker", "ÖLÇEKLENEBİLİR TİCARİ ÇEKİRDEK", "SCALABLE COMMERCIAL CORE", "text"),
    ("market.h2", "Danışmanlık değil,<br><span>ürünlere gömülebilen karar motoru.</span>",
     "Not consulting,<br><span>a decision engine that embeds in products.</span>", "html"),
    ("market.p",
     "Özel analiz ve teknik danışmanlık ek gelir olabilir. Yatırım yapılabilir ana yön ise farklı müşteri cihazlarında tekrar kullanılabilecek model-donanım seçim ve doğrulama motorudur.",
     "Custom analysis and technical consulting can be additional revenue. The investable core is a model-hardware selection and verification engine reusable across many customer devices.", "text"),
    ("market.c1t", "Sistem entegratörleri", "System integrators", "text"),
    ("market.c1p", "Müşteri donanımını hızla boyutlandırmak ve kurulum risklerini azaltmak için.",
     "To size customer hardware quickly and cut deployment risk.", "text"),
    ("market.c1s", "Uygunluk raporu • Kurulum profili • Teknik destek", "Compatibility report • Install profile • Technical support", "text"),
    ("market.c2t", "Yazılım firmaları", "Software companies", "text"),
    ("market.c2p", "Yerel yapay zekâ özelliğini farklı kullanıcı cihazlarına güvenle dağıtmak için.",
     "To ship a local AI feature reliably across heterogeneous user devices.", "text"),
    ("market.c2s", "SDK • Otomatik profil seçimi • Sürüm takibi", "SDK • Automatic profile selection • Version tracking", "text"),
    ("market.c3t", "Donanım sağlayıcıları", "Hardware vendors", "text"),
    ("market.c3p", "Sistemlerini gerçek model ve kullanım senaryolarıyla eşleştirerek sunmak için.",
     "To present their systems matched to real models and usage scenarios.", "text"),
    ("market.c3s", "Model matrisi • Performans kartı • White-label rapor", "Model matrix • Performance card • White-label report", "text"),

    # roadmap
    ("roadmap.kicker", "12 AYLIK GELECEK PLANI", "12-MONTH PLAN", "text"),
    ("roadmap.h2", "Teknik çekirdekten<br><span>tekrar satılabilir ürüne.</span>",
     "From technical core<br><span>to a repeatable product.</span>", "html"),
    ("roadmap.p1t", "Müşteri doğrulama", "Customer validation", "text"),
    ("roadmap.p1p", "Entegratör görüşmeleri, gerçek kullanım senaryoları ve ödeme isteği.",
     "Integrator interviews, real usage scenarios and willingness to pay.", "text"),
    ("roadmap.p2t", "Model ve donanım kataloğu", "Model and hardware catalogue", "text"),
    ("roadmap.p2p", "Gerçek model dosyaları, lisanslar, ölçüm profilleri ve hata kayıtları.",
     "Real model files, licences, measurement profiles and failure records.", "text"),
    ("roadmap.p3t", "Yerel ölçüm aracı", "Local measurement tool", "text"),
    ("roadmap.p3p", "Donanım keşfi, kısa hız/bellek testleri ve güvenli geri dönüş profilleri.",
     "Hardware discovery, short speed/memory tests and safe fallback profiles.", "text"),
    ("roadmap.p4t", "Kurumsal SDK", "Enterprise SDK", "text"),
    ("roadmap.p4p", "Yazılım ürünlerine gömülebilen model seçim ve yapılandırma motoru.",
     "A model-selection and configuration engine embeddable in software products.", "text"),
    ("roadmap.p5t", "Pilot ve fiyatlandırma", "Pilot and pricing", "text"),
    ("roadmap.p5p", "Gerçek cihaz filoları, ölçülebilir fayda ve ticari paket doğrulaması.",
     "Real device fleets, measurable benefit and commercial package validation.", "text"),

    # vision
    ("vision.kicker", "UZUN VADELİ VİZYON", "LONG-TERM VISION", "text"),
    ("vision.h2", "Yerel yapay zekâ için<br><span>uyumluluk ve karar katmanı.</span>",
     "A compatibility and decision layer<br><span>for local AI.</span>", "html"),
    ("vision.p",
     "Model seçimiyle başlayan Lokum Core; zamanla her donanım, model dosyası, çalışma zamanı ve görev sonucunu birbirine bağlayan bir kanıt ağı oluşturmayı hedefliyor. Böylece ekipler yalnız “hangi model?” sorusunu değil, “bu öneri hangi ölçümlere dayanıyor ve başka bir cihazda tekrar üretilebilir mi?” sorusunu da yanıtlayabilecek.",
     "Starting with model selection, Lokum Core aims to grow into a proof network linking every piece of hardware, model file, runtime and task result. Teams will then answer not only “which model?” but also “what measurements back this recommendation, and can it be reproduced on another device?”", "text"),
    ("vision.chip1", "Model seçimi", "Model selection", "text"),
    ("vision.chip2", "Donanım uygunluğu", "Hardware fit", "text"),
    ("vision.chip3", "Türkçe değerlendirme", "Turkish evaluation", "text"),
    ("vision.chip4", "Sürüm karşılaştırma", "Version comparison", "text"),
    ("vision.chip5", "Kanıt kartı ve denetim izi", "Proof card and audit trail", "text"),

    # cta
    ("cta.kicker", "PİLOT VE İŞ BİRLİĞİ", "PILOT AND PARTNERSHIP", "text"),
    ("cta.h2", "Yerel yapay zekâ kurulumunuzu<br>ölçülebilir hâle getirelim.",
     "Let us make your local AI deployment measurable.", "html"),
    ("cta.b1", "Görüşme başlat <span>↗</span>", "Start a conversation <span>↗</span>", "html"),
    ("cta.b2", "LinkedIn sayfası", "LinkedIn page", "text"),

    # footer
    ("footer.tag", "Donanım farkındalıklı yerel yapay zekâ model seçimi ve doğrulaması.",
     "Hardware-aware local AI model selection and verification.", "text"),
    ("footer.copy", "© 2026 Lokum Core", "© 2026 Lokum Core", "text"),
]


def esc_re(s: str) -> str:
    return re.escape(s)


def inject(html: str, tr: str, key: str, mode: str) -> tuple[str, bool]:
    """TR metnini kapsayan ilk etikete data-i18n ekle."""
    attr = "data-i18n-html" if mode == "html" else "data-i18n"

    # 1) dogrudan ">TR<" deseni
    pat = re.compile(r"<([a-zA-Z][\w-]*)((?:\s[^<>]*?)?)>(" + esc_re(tr) + r")</\1>")
    m = pat.search(html)
    if m:
        tag, attrs = m.group(1), m.group(2) or ""
        if "data-i18n" in attrs:
            return html, False
        new = f"<{tag}{attrs} {attr}=\"{key}\">{m.group(3)}</{tag}>"
        return html[: m.start()] + new + html[m.end():], True

    # 2) satir ici: ayni satirda ">TR<" (kardes etiketli, or. <em>01</em><h3>TR</h3>)
    pat2 = re.compile(r"<([a-zA-Z][\w-]*)((?:\s[^<>]*?)?)>(" + esc_re(tr) + r")<")
    m = pat2.search(html)
    if m:
        tag, attrs = m.group(1), m.group(2) or ""
        if "data-i18n" in attrs:
            return html, False
        new = f"<{tag}{attrs} {attr}=\"{key}\">{m.group(3)}<"
        return html[: m.start()] + new + html[m.end():], True

    return html, False


def main() -> int:
    html = HTML.read_text(encoding="utf-8")
    before = html

    strings = json.loads(STRINGS.read_text(encoding="utf-8"))

    added = []
    failed = []

    # problem/engine/market/roadmap kartlarinda ayni metin bir kez gecer; sira onemli
    for key, tr, en, mode in PAIRS:
        strings[key] = [tr, en]
        html, ok = inject(html, tr, key, mode)
        if ok:
            added.append(key)
        elif f'data-i18n="{key}"' in html or f'data-i18n-html="{key}"' in html:
            pass  # zaten var
        else:
            failed.append(key)

    if html != before:
        HTML.write_text(html, encoding="utf-8", newline="\n")
    STRINGS.write_text(json.dumps(strings, ensure_ascii=False, indent=2) + "\n",
                       encoding="utf-8", newline="\n")

    print(f"[eklendi] {len(added)} etiket")
    if failed:
        print(f"[BASARISIZ] {len(failed)} anahtar eslesmedi:", file=sys.stderr)
        for k in failed:
            print("  -", k, file=sys.stderr)
        return 1
    print("[ok] tum anahtarlar enjekte edildi")
    return 0


if __name__ == "__main__":
    sys.exit(main())
