package main

// main.go — komut satırı.
//
//   lokumrun detect                     → yalnız donanım raporu
//   lokumrun measure --model X.gguf     → tam ölçüm + kanıt kartı
//   lokumrun verify --nonce N           → siteyle protokol akışı (hash dönüşü)
//   lokumrun ui                         → yerel web arayüzü (sitenin bileşenleri)
//
// Varsayılan: model verilmişse measure, verilmemişse detect.

import (
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

func nowISO() string { return time.Now().UTC().Format(time.RFC3339) }

func defaultParams() Params {
	return Params{
		Ctx: 4096, KVK: "q8_0", KVV: "q4_0", NGPULayers: 99,
		FlashAttn: true, Batch: 512, UBatch: 512,
	}
}

// uiRunner — testlerde değiştirilebilir cmdUI girişi.
var uiRunner = cmdUI

// runMain — main'in test edilebilir hâli. args, os.Args biçimindedir (args[0] = program).
// Argüman yoksa (çift tıklama) usage basıp kaybolmak yerine yerel arayüzü başlatır.
func runMain(args []string) error {
	if len(args) < 2 {
		fmt.Println("Lokum Core yerel arayüzü başlatılıyor…")
		fmt.Println("Konsolu kapatmak aracı kapatır. Ayrıntı: lokumrun --help")
		uiRunner(nil)
		return nil
	}
	switch args[1] {
	case "detect":
		cmdDetect(args[2:])
	case "measure":
		cmdMeasure(args[2:])
	case "verify":
		cmdVerify(args[2:])
	case "ui":
		cmdUI(args[2:])
	case "register":
		if err := RegisterProtocol(); err != nil {
			fmt.Fprintf(os.Stderr, "protokol kaydı başarısız: %v\n", err)
			fmt.Fprintln(os.Stderr, "sorun değil: kanıt kartını siteye dosya olarak sürükleyebilirsiniz.")
			os.Exit(1)
		}
		fmt.Println("lokumrun:// kaydedildi. Kaldırmak için: lokumrun unregister")
	case "unregister":
		if err := UnregisterProtocol(); err != nil {
			fmt.Fprintf(os.Stderr, "kaldırma başarısız: %v\n", err)
			os.Exit(1)
		}
		fmt.Println("lokumrun:// kaydı kaldırıldı.")
	case "version", "--version", "-v":
		fmt.Printf("lokumrun %s (%s/%s)\n", toolVersion, runtime.GOOS, runtime.GOARCH)
	case "help", "--help", "-h":
		printUsage()
	default:
		// Bilinmeyen komut: model yolu olarak dene
		if strings.HasSuffix(strings.ToLower(args[1]), ".gguf") {
			cmdMeasure(args[1:])
			return nil
		}
		fmt.Fprintf(os.Stderr, "bilinmeyen komut: %s\n\n", args[1])
		printUsage()
		os.Exit(2)
	}
	return nil
}

func main() {
	if err := runMain(os.Args); err != nil {
		os.Exit(1)
	}
}

func printUsage() {
	fmt.Print(`lokumrun — Lokum Core yerel ölçüm aracı

Kullanım:
  lokumrun detect                         Donanımı algıla ve raporla
  lokumrun measure --model <dosya.gguf>   Kısa ölçüm, Çalıştırma Kanıt Kartı üret
  lokumrun verify --nonce <n>             Siteden gelen doğrulama isteğini işle
  lokumrun ui [--addr 127.0.0.1:0]        Yerel web arayüzü aç
  lokumrun register                       lokumrun:// protokolünü kaydet
  lokumrun unregister                     Kaydı kaldır
  lokumrun version                        Sürüm

measure seçenekleri:
  --model PATH        GGUF model dosyası (zorunlu)
  --ctx N             Bağlam uzunluğu (varsayılan 4096)
  --kv-k TYPE         K anahtar tipi: f16|q8_0|q4_0 (varsayılan q8_0)
  --kv-v TYPE         V anahtar tipi: f16|q8_0|q4_0 (varsayılan q4_0)
  --ngl N             GPU'ya verilecek katman (-1 = hepsi)
  --gpus "0"          CUDA_VISIBLE_DEVICES
  --tensor-split      Ör. 0.6,0.4 (çift GPU)
  --llama-server PATH llama-server yolu (boşsa PATH'te aranır)
  --out PATH          Kanıt kartı JSON çıktısı (varsayılan: <temp>/lokumrun.json)
  --keep              Geçici klasörü silme (hata ayıklama)
  --quiet             Yalnız JSON yaz
  --open-url          Siteye hash dönüşü için tarayıcıyı aç

Gizlilik:
  Yönetici yetkisi istemez. Servis kurmaz. Registry'ye yazmaz.
  Telemetri yoktur. Ağa yalnız tarayıcı açmak için çıkar.
  Geçici klasörü çıkışta siler.

Kaynak ve SHA-256: https://github.com/lokum-core/lokumcore.tech
`)
}

// ---------------------------------------------------------------- detect

func cmdDetect(args []string) {
	fs := flag.NewFlagSet("detect", flag.ExitOnError)
	quiet := fs.Bool("quiet", false, "yalnız JSON")
	out := fs.String("out", "", "JSON çıktı dosyası")
	_ = fs.Parse(args)

	d := Detect()
	if *quiet {
		fmt.Println(d.JSON())
	} else {
		fmt.Println(d.JSON())
	}
	if *out != "" {
		os.WriteFile(*out, []byte(d.JSON()), 0o644)
	}
}

// ---------------------------------------------------------------- measure

func cmdMeasure(args []string) {
	fs := flag.NewFlagSet("measure", flag.ExitOnError)
	model := fs.String("model", "", "GGUF model dosyası")
	ctx := fs.Int("ctx", 4096, "bağlam uzunluğu")
	kvk := fs.String("kv-k", "q8_0", "K tipi")
	kvv := fs.String("kv-v", "q4_0", "V tipi")
	ngl := fs.Int("ngl", 99, "GPU katman sayısı")
	gpus := fs.String("gpus", "", "CUDA_VISIBLE_DEVICES")
	split := fs.String("tensor-split", "", "tensor split, ör. 0.6,0.4")
	lsPath := fs.String("llama-server", "", "llama-server yolu")
	outPath := fs.String("out", "", "kanıt kartı çıktısı")
	keep := fs.Bool("keep", false, "geçici klasörü silme")
	quiet := fs.Bool("quiet", false, "yalnız JSON")
	openURL := fs.Bool("open-url", false, "sonucu tarayıcıda aç")
	site := fs.String("site", "https://lokum-core.github.io/lokumcore.tech/", "dönüş adresi")
	nonce := fs.String("nonce", "", "site tarafından verilen nonce")
	_ = fs.Parse(args)

	if *model == "" && fs.NArg() > 0 {
		*model = fs.Arg(0)
	}
	if *model == "" {
		fmt.Fprintln(os.Stderr, "hata: --model gerekli (ya da ilk argüman olarak .gguf yolu)")
		os.Exit(2)
	}
	if _, err := os.Stat(*model); err != nil {
		fmt.Fprintf(os.Stderr, "hata: model bulunamadı: %s\n", *model)
		os.Exit(2)
	}

	sess, err := NewSession()
	if err != nil {
		fmt.Fprintf(os.Stderr, "uyarı: geçici klasör açılamadı: %v\n", err)
		sess = &Session{Dir: os.TempDir()}
	}
	selfDelete := sess.SelfDeleteArmed()
	defer func() {
		if !*keep {
			sess.Close()
			selfDelete()
		}
	}()

	logf := func(s string) {
		if !*quiet {
			fmt.Fprintln(os.Stderr, "  "+s)
		}
	}

	p := defaultParams()
	p.Ctx, p.KVK, p.KVV, p.NGPULayers = *ctx, *kvk, *kvv, *ngl
	p.GPUs, p.TensorSplit = *gpus, *split

	if !*quiet {
		fmt.Fprintln(os.Stderr, "Lokum Core — yerel ölçüm")
		fmt.Fprintln(os.Stderr, "  donanım algılanıyor…")
	}
	d := Detect()
	if !*quiet {
		for _, g := range d.GPUs {
			vram := "—"
			if g.VRAMTotalMiB != nil {
				vram = fmt.Sprintf("%.0f MiB", *g.VRAMTotalMiB)
			}
			fmt.Fprintf(os.Stderr, "  GPU %d: %s (%s)\n", g.Index, g.Name, vram)
		}
		fmt.Fprintln(os.Stderr, "  model yükleniyor (30–120 s sürebilir)…")
	}

	mref, rt, m, measured := Measure(&d, *model, p, *lsPath, logf)
	card := newCard(d, mref, rt, &p, m, measured)
	if *nonce != "" {
		card.Notes = append(card.Notes, "site nonce: "+*nonce)
	}

	js := card.JSON()
	if *outPath == "" {
		*outPath = sess.Path("lokumrun.json")
	}
	if err := os.MkdirAll(filepath.Dir(*outPath), 0o755); err == nil {
		_ = os.WriteFile(*outPath, []byte(js), 0o644)
	}

	if *quiet {
		fmt.Println(js)
	} else {
		fmt.Println()
		fmt.Print(card.humanSummary())
		fmt.Printf("\n  Kanıt kartı  : %s\n", *outPath)
	}

	if *openURL {
		u, err := BuildReturnURL(*site, card, *nonce)
		if err == nil {
			err = openBrowser(u)
		}
		if err == nil {
			if !*quiet {
				fmt.Printf("  Tarayıcı     : açıldı\n")
			}
		} else if !*quiet {
			fmt.Fprintf(os.Stderr, "  Tarayıcı     : %v\n", err)
			if u != "" {
				fmt.Fprintf(os.Stderr, "  Elle açın    : %s\n", u)
			}
		}
	}

	if !measured {
		os.Exit(1)
	}
}

// ---------------------------------------------------------------- verify

func cmdVerify(args []string) {
	fs := flag.NewFlagSet("verify", flag.ExitOnError)
	nonce := fs.String("nonce", "", "nonce")
	ctx := fs.Int("ctx", 4096, "bağlam")
	kvk := fs.String("kvk", "q8_0", "K tipi")
	kvv := fs.String("kvv", "q4_0", "V tipi")
	ngl := fs.Int("ngl", 99, "ngl")
	goal := fs.String("goal", "", "amaç")
	model := fs.String("model", "", "model yolu")
	site := fs.String("site", "https://lokum-core.github.io/lokumcore.tech/", "dönüş adresi")
	_ = fs.Parse(args)

	p := defaultParams()
	p.Ctx, p.KVK, p.KVV, p.NGPULayers = *ctx, *kvk, *kvv, *ngl

	if *model == "" {
		// Model verilmemişse: donanım raporu + protokol adresi
		d := Detect()
		fmt.Println(d.JSON())
		fmt.Println()
		fmt.Println("Ölçüm için model gerekli. Model yolu verin:")
		fmt.Printf("  lokumrun verify --nonce %s --model <dosya.gguf>\n", *nonce)
		fmt.Println()
		fmt.Println("Protokol adresi:", BuildProtocolURL(*nonce, p, *goal))
		return
	}

	// Model varsa measure akışını kullan
	extra := []string{"--model", *model, "--nonce", *nonce, "--site", *site,
		"--open-url", "--ctx", fmt.Sprint(*ctx), "--kv-k", *kvk, "--kv-v", *kvv,
		"--ngl", fmt.Sprint(*ngl)}
	cmdMeasure(extra)
}

// ---------------------------------------------------------------- yardımcı

func openBrowser(u string) error {
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "windows":
		cmd = exec.Command("rundll32", "url.dll,FileProtocolHandler", u)
	case "darwin":
		cmd = exec.Command("open", u)
	default:
		cmd = exec.Command("xdg-open", u)
	}
	return cmd.Start()
}

// jsonOut — testlerde kullanılan yardımcı
func jsonOut(v any) string {
	b, _ := json.MarshalIndent(v, "", "  ")
	return string(b)
}
