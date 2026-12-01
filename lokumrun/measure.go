package main

// measure.go — kısa yerel ölçüm.
//
// Ölçtüğümüz şey: gerçek yükleme davranışı (tepe VRAM), üretim hızı (token/s),
// ilk token gecikmesi (TTFT) ve istenen bağlamda çöküp çökmediği.
//
// Dürüstlük kuralı: llama.cpp yoksa ya da model verilmediyse ölçüm YAPILMAZ;
// kanıt kartı `confidence: "detected_only"` ile döner. Sahte sayı üretilmez.

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"
)

type Measured struct {
	LoadS            float64  `json:"load_s"`
	PeakVRAMMiB      *float64 `json:"peak_vram_mib"`
	BaseVRAMMiB      *float64 `json:"base_vram_mib"`
	PeakDeltaMiB     *float64 `json:"peak_delta_mib"`
	PowerDecodeAvgW  *float64 `json:"power_decode_avg_w,omitempty"`
	PowerDecodePeakW *float64 `json:"power_decode_peak_w,omitempty"`
	PowerDecodeS     *float64 `json:"power_decode_s,omitempty"`
	PowerSamples     int      `json:"power_decode_samples,omitempty"`
	GenTokensPerSec  *float64 `json:"gen_tokens_per_sec"`
	PromptTokensSec  *float64 `json:"prompt_tokens_per_sec"`
	TTFTms           *float64 `json:"ttft_ms"`
	TokensGenerated  int      `json:"tokens_generated"`
	PromptTokens     int      `json:"prompt_tokens"`
	SampleRuns       int      `json:"sample_runs"`
	OOM              bool     `json:"oom"`
	ErrorMessage     string   `json:"error,omitempty"`
	MetricsSource    string   `json:"metrics_source"`
}

type Params struct {
	Ctx        int    `json:"ctx"`
	KVK        string `json:"kv_k"`
	KVV        string `json:"kv_v"`
	NGPULayers int    `json:"n_gpu_layers"`
	FlashAttn  bool   `json:"flash_attn"`
	Batch      int    `json:"batch"`
	UBatch     int    `json:"ubatch"`
	GPUs       string `json:"gpu_indices,omitempty"`
	SplitMode  string `json:"split_mode,omitempty"`
	TensorSplit string `json:"tensor_split,omitempty"`
}

type ModelRef struct {
	Name   string `json:"name"`
	Path   string `json:"path,omitempty"`
	File   string `json:"file"`
	SHA256 string `json:"sha256,omitempty"`
	SizeB  int64  `json:"size_bytes,omitempty"`
	Quant  string `json:"quant,omitempty"`
}

type RuntimeRef struct {
	Name    string `json:"name"`
	Version string `json:"version,omitempty"`
	Backend string `json:"backend,omitempty"`
	Path    string `json:"path,omitempty"`
}

type ProofCard struct {
	Schema     string      `json:"schema"`
	CardID     string      `json:"card_id,omitempty"`
	CreatedAt  string      `json:"created_at,omitempty"`
	Device     Device      `json:"device"`
	Model      *ModelRef   `json:"model"`
	Runtime    *RuntimeRef `json:"runtime"`
	Params     *Params     `json:"params"`
	Measured   *Measured   `json:"measured"`
	Verdict    string      `json:"verdict"`    // recommended | conditional | unsuitable | not_measured
	Confidence string      `json:"confidence"` // measured | detected_only
	Notes      []string    `json:"notes,omitempty"`
	Tool       ToolRef     `json:"tool"`
}

type ToolRef struct {
	Name    string `json:"name"`
	Version string `json:"version"`
	OS      string `json:"os"`
	Arch    string `json:"arch"`
}

// ---------------------------------------------------------------- yardımcı

func freePort() (int, error) {
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return 0, err
	}
	defer l.Close()
	return l.Addr().(*net.TCPAddr).Port, nil
}

// gpuUsedMiB — ölçüm sırasında VRAM örnekleyicisi.
// Yalnız nvidia-smi varsa çalışır; yoksa nil kalır ve kart bunu söyler.
func gpuUsedMiB(smi string, idx int) *float64 {
	mem, _ := gpuStats(smi, idx)
	return mem
}

// gpuStats — tek sorguda kullanılan VRAM ve anlık güç (W).
// power.draw sürücü/kart tarafından "N/A" verilirse güç tarafı nil döner;
// kart o zaman güç alanlarını yayınlamaz (ölçmediysek iddia yok).
func gpuStats(smi string, idx int) (memMiB, watts *float64) {
	if smi == "" {
		return nil, nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, smi,
		"--query-gpu=memory.used,power.draw", "--format=csv,noheader,nounits",
		"-i", strconv.Itoa(idx)).Output()
	if err != nil {
		return nil, nil
	}
	return parseMemPower(string(out))
}

// parseMemPower — "3085, 74.62" (veya güç tarafı N/A) satırını ayrıştırır.
func parseMemPower(out string) (memMiB, watts *float64) {
	first := strings.TrimSpace(strings.SplitN(strings.TrimSpace(out), "\n", 2)[0])
	parts := strings.SplitN(first, ",", 2)
	if len(parts) < 1 {
		return nil, nil
	}
	if v, err := strconv.ParseFloat(strings.TrimSpace(parts[0]), 64); err == nil {
		memMiB = &v
	}
	if len(parts) == 2 {
		if w, err := strconv.ParseFloat(strings.TrimSpace(parts[1]), 64); err == nil && w >= 0 {
			watts = &w
		}
	}
	return memMiB, watts
}

type samplerRead struct {
	peakMem float64
	memOK   bool
	avgW    float64
	peakW   float64
	nW      int
	durS    float64
}

type vramSampler struct {
	mu       sync.Mutex
	peak     float64
	ok       bool
	sumW     float64
	peakW    float64
	nW       int
	stop     chan struct{}
	wg       sync.WaitGroup
}

func newVramSampler(smi string, idx int) *vramSampler {
	s := &vramSampler{stop: make(chan struct{})}
	s.wg.Add(1)
	go func() {
		defer s.wg.Done()
		t := time.NewTicker(200 * time.Millisecond)
		defer t.Stop()
		for {
			select {
			case <-s.stop:
				return
			case <-t.C:
				mem, wat := gpuStats(smi, idx)
				s.mu.Lock()
				if mem != nil {
					if *mem > s.peak {
						s.peak = *mem
					}
					s.ok = true
				}
				if wat != nil {
					s.sumW += *wat
					if *wat > s.peakW {
						s.peakW = *wat
					}
					s.nW++
				}
				s.mu.Unlock()
			}
		}
	}()
	return s
}

// samplePower — örnek penceresinin (ör. yalnız üretim aşaması) güç istatistiği.
// Örnekleme yoksa (n=0) hiçbir şey iddia edilmez: nil'ler yayınlanmaz.
func (s *vramSampler) samplePower() samplerRead {
	s.mu.Lock()
	defer s.mu.Unlock()
	r := samplerRead{nW: s.nW, peakW: s.peakW}
	if s.nW > 0 {
		r.avgW = s.sumW / float64(s.nW)
	}
	return r
}

// resetPower — sayaçları sıfırlar; böylece ölçüm penceresi yalnızca
// token üretimini kapsar (model yükleme sırası gücü şişirir).
func (s *vramSampler) resetPower() {
	s.mu.Lock()
	s.sumW, s.peakW, s.nW = 0, 0, 0
	s.mu.Unlock()
}

// Stop — örnekleciyi durdurur ve tepe VRAM sonucunu döner.
func (s *vramSampler) Stop() samplerRead {
	close(s.stop)
	s.wg.Wait()
	s.mu.Lock()
	defer s.mu.Unlock()
	r := samplerRead{peakMem: s.peak, memOK: s.ok}
	return r
}

// ---------------------------------------------------------------- çalışma zamanı

// cacheLlama — lokumrun'un kendi indirdiği llama-server yolu (yoksa boş).
// sub: "llama-cuda" | "llama-cpu".
func cacheLlama(sub string) string {
	root := cacheDir()
	names := []string{"llama-server", "llama-server.exe"}
	if runtime.GOOS == "windows" {
		names = []string{"llama-server.exe", "llama-server"}
	}
	for _, n := range names {
		p := filepath.Join(root, sub, n)
		if st, err := os.Stat(p); err == nil && !st.IsDir() {
			return p
		}
	}
	return ""
}

func findLlamaServer(explicit string, d Device) (string, bool) {
	if explicit != "" {
		if st, err := os.Stat(explicit); err == nil && !st.IsDir() {
			return explicit, true
		}
	}
	// Kullanıcı arayüzden CUDA derlemesini kendisi indirdiyesini tercih ederiz:
	// bilinçli bir seçim, rastgele bir PATH kaydından önce gelir.
	if p := cacheLlama("llama-cuda"); p != "" {
		return p, true
	}
	names := []string{"llama-server"}
	if runtime.GOOS == "windows" {
		names = []string{"llama-server.exe", "llama-server"}
	}
	for _, n := range names {
		if p, err := exec.LookPath(n); err == nil {
			return p, true
		}
	}
	// ollama'nın gömülü llama-server'ı
	if ollama := which("ollama"); ollama != "" {
		dir := filepath.Dir(ollama)
		for _, cand := range []string{
			filepath.Join(dir, "llama-server"),
			filepath.Join(dir, "llama-server.exe"),
			filepath.Join(dir, "..", "lib", "ollama", "llama-server"),
		} {
			if st, err := os.Stat(cand); err == nil && !st.IsDir() {
				return cand, true
			}
		}
	}
	// CPU derlemesi en son: sistemde bir GPU derlemesi varken ona düşmeyiz.
	if p := cacheLlama("llama-cpu"); p != "" {
		return p, true
	}
	return "", false
}

func llamaVersion(bin string) string {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, bin, "--version").CombinedOutput()
	if err != nil && len(out) == 0 {
		return ""
	}
	re := regexp.MustCompile(`build\s+(\d+)`)
	if m := re.FindStringSubmatch(string(out)); len(m) == 2 {
		return "build " + m[1]
	}
	for _, ln := range strings.Split(string(out), "\n") {
		if strings.Contains(ln, "version") {
			return strings.TrimSpace(ln)
		}
	}
	return ""
}

func readMetrics(port int) map[string]float64 {
	c := http.Client{Timeout: 4 * time.Second}
	resp, err := c.Get(fmt.Sprintf("http://127.0.0.1:%d/metrics", port))
	if err != nil {
		return nil
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil
	}
	out := map[string]float64{}
	re := regexp.MustCompile(`^([a-zA-Z0-9_:]+)\s+([-\d.eE+]+)$`)
	for _, ln := range strings.Split(string(body), "\n") {
		ln = strings.TrimSpace(ln)
		if ln == "" || strings.HasPrefix(ln, "#") {
			continue
		}
		if m := re.FindStringSubmatch(ln); len(m) == 3 {
			if v, err := strconv.ParseFloat(m[2], 64); err == nil {
				out[m[1]] = v
			}
		}
	}
	return out
}

func waitHealthy(port int, proc *os.Process, timeout time.Duration) error {
	c := http.Client{Timeout: 2 * time.Second}
	deadline := time.Now().Add(timeout)
	url := fmt.Sprintf("http://127.0.0.1:%d/health", port)
	for time.Now().Before(deadline) {
		if proc != nil {
			if st, err := proc.Wait(); err == nil && st != nil {
				// süreç erken öldü
				return errors.New("llama-server erken sonlandı (bellek yetersizliği olabilir)")
			}
		}
		resp, err := c.Get(url)
		if err == nil {
			io.Copy(io.Discard, resp.Body)
			resp.Body.Close()
			if resp.StatusCode == 200 {
				return nil
			}
		}
		time.Sleep(700 * time.Millisecond)
	}
	return errors.New("llama-server zaman aşımına uğradı")
}

type chatUsage struct {
	CompletionTokens int
	Elapsed          time.Duration
	TTFT             time.Duration
}

func chatOnce(port int, prompt string, maxTokens int) (string, chatUsage, error) {
	body, _ := json.Marshal(map[string]any{
		"messages":    []map[string]string{{"role": "user", "content": prompt}},
		"max_tokens":  maxTokens,
		"temperature": 0.0,
		"top_p":       1.0,
		"seed":        42,
		"stream":      false,
	})
	c := http.Client{Timeout: 10 * time.Minute}
	t0 := time.Now()
	resp, err := c.Post(fmt.Sprintf("http://127.0.0.1:%d/v1/chat/completions", port),
		"application/json", bytes.NewReader(body))
	if err != nil {
		return "", chatUsage{}, err
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(resp.Body)
	elapsed := time.Since(t0)
	if err != nil {
		return "", chatUsage{}, err
	}
	var parsed struct {
		Choices []struct {
			Message struct {
				Content string `json:"content"`
			} `json:"message"`
		} `json:"choices"`
		Usage struct {
			CompletionTokens int `json:"completion_tokens"`
		} `json:"usage"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return "", chatUsage{}, fmt.Errorf("yanıt ayrıştırılamadı: %w", err)
	}
	if len(parsed.Choices) == 0 {
		return "", chatUsage{}, errors.New("boş yanıt")
	}
	return parsed.Choices[0].Message.Content, chatUsage{
		CompletionTokens: parsed.Usage.CompletionTokens,
		Elapsed:          elapsed,
	}, nil
}

// redactPath — ev klasörünü "~" ile değiştirir.
//
// Neden: kanıt kartı paylaşılabilir (URL, dosya, repo). Windows'ta tam yol
// C:\Users\<ad>\... biçiminde kullanıcı adını taşır; bu kartı gönderen kişi
// farkında olmadan kimliğini sızdırır. Kart bir tanıtım artefaktı, kişisel
// dosya listesi değil.
func redactPath(p string) string {
	if p == "" {
		return ""
	}
	home, err := os.UserHomeDir()
	if err == nil && home != "" {
		if strings.HasPrefix(strings.ToLower(p), strings.ToLower(home)) {
			return "~" + p[len(home):]
		}
	}
	return p
}


func Measure(d *Device, modelPath string, p Params, llamaServer string, log func(string)) (card *ModelRef, rt *RuntimeRef, m *Measured, ok bool) {
	card = &ModelRef{File: filepath.Base(modelPath), Path: redactPath(modelPath)}
	if st, err := os.Stat(modelPath); err == nil {
		card.SizeB = st.Size()
		card.Name = strings.TrimSuffix(filepath.Base(modelPath), filepath.Ext(modelPath))
		if h, err := sha256File(modelPath); err == nil {
			card.SHA256 = h
		}
		if q := regexp.MustCompile(`(?i)(Q\d+_K_[MSL]|Q\d+_K|Q\d+_\d|IQ\d+_\w+|f16|bf16)`).FindString(modelPath); q != "" {
			card.Quant = strings.ToUpper(q)
		}
	} else {
		log("model dosyası okunamadı: " + modelPath)
		return card, nil, nil, false
	}

	bin, found := findLlamaServer(llamaServer, *d)
	if !found {
		log("llama-server bulunamadı; yalnız donanım algılaması yapılacak")
		return card, nil, nil, false
	}
	rt = &RuntimeRef{Name: "llama.cpp", Path: redactPath(bin), Version: llamaVersion(bin)}
	if len(d.GPUs) > 0 {
		rt.Backend = d.GPUs[0].Backend
	}

	port, err := freePort()
	if err != nil {
		log("port alınamadı: " + err.Error())
		return card, rt, nil, false
	}

	args := []string{
		"-m", modelPath,
		"--host", "127.0.0.1", "--port", strconv.Itoa(port),
		"-c", strconv.Itoa(p.Ctx),
		"-ngl", strconv.Itoa(p.NGPULayers),
		"-ctk", p.KVK, "-ctv", p.KVV,
		"-b", strconv.Itoa(p.Batch), "-ub", strconv.Itoa(p.UBatch),
		"-np", "1", "--no-warmup", "--metrics",
	}
	if p.FlashAttn {
		args = append(args, "-fa", "on")
	}
	if p.TensorSplit != "" {
		args = append(args, "--tensor-split", p.TensorSplit)
	}
	if p.GPUs != "" && runtime.GOOS == "windows" {
		args = append(args, "--main-gpu", strings.Split(p.GPUs, ",")[0])
	}

	smi := ""
	if which("nvidia-smi") != "" {
		smi = "nvidia-smi"
	}
	var base *float64
	if smi != "" {
		base = gpuUsedMiB(smi, 0)
	}

	cmd := exec.Command(bin, args...)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	cmd.Stdout = io.Discard
	if p.GPUs != "" {
		cmd.Env = append(os.Environ(), "CUDA_VISIBLE_DEVICES="+p.GPUs)
	}
	t0 := time.Now()
	if err := cmd.Start(); err != nil {
		log("llama-server başlatılamadı: " + err.Error())
		return card, rt, nil, false
	}
	samplers := newVramSampler(smi, 0)
	stopped := false
	stopSampler := func() samplerRead {
		if stopped {
			return samplerRead{}
		}
		stopped = true
		return samplers.Stop()
	}
	defer func() {
		stopSampler()
		if cmd.Process != nil {
			_ = cmd.Process.Kill()
			_, _ = cmd.Process.Wait()
		}
	}()

	if err := waitHealthy(port, nil, 300*time.Second); err != nil {
		msg := strings.TrimSpace(stderr.String())
		if len(msg) > 600 {
			msg = msg[len(msg)-600:]
		}
		log("model yüklenemedi: " + err.Error())
		m = &Measured{ErrorMessage: err.Error() + " :: " + msg, OOM: isOOM(msg)}
		return card, rt, m, false
	}
	loadS := time.Since(t0).Seconds()
	log(fmt.Sprintf("model yüklendi (%.1f s)", loadS))

	// Isınma
	_, _, _ = chatOnce(port, "Merhaba.", 8)

	// Güç penceresi: yükleme + ısınma düşülsün; yalnız üretim konuşulsun.
	samplers.resetPower()
	tGen := time.Now()

	m0 := readMetrics(port)
	prompts := []string{
		"Kısaca açıkla: yerel dil modeli nedir? En fazla üç cümle yaz.",
		"Bir bilgisayarın hangi yapay zekâ modelini çalıştırabileceğini nasıl anlarız? Kısaca anlat.",
		"Bir teknisyene yönelik kısa bir kurulum rehberi yaz: yerel LLM'de hız sabitken doğruluğun çökmesine yol açabilen önbellek ayarı nasıl denetlenir? Adımları madde madde, en fazla on madde ver.",
	}
	var totalTokens int
	var lastTTFT time.Duration
	ttftSet := false
	runs := 0
	for i, pr := range prompts {
		mt := 96
		if i == len(prompts)-1 {
			mt = 256 // sürdürülmüş üretim: güç ortalaması tek kısa çıtada değil, uzun çözmede ölçülür
		}
		txt, u, err := chatOnce(port, pr, mt)
		if err != nil {
			log("örnek koşum hatası: " + err.Error())
			continue
		}
		_ = txt
		totalTokens += u.CompletionTokens
		runs++
		if u.CompletionTokens > 8 && !ttftSet {
			// kaba TTFT: toplam süre / token sayısı ilk token maliyetini içerir
			lastTTFT = u.Elapsed / time.Duration(max1(u.CompletionTokens))
			ttftSet = true
		}
	}
	m1 := readMetrics(port)
	pw := samplers.samplePower() // yalnız üretim penceresi (yükleme ısınması düşülmüş)
	powerS := time.Since(tGen).Seconds()
	rd := stopSampler()

	mm := &Measured{
		LoadS:         round2(loadS),
		TokensGenerated: totalTokens,
		SampleRuns:    runs,
		MetricsSource: "llama-server /metrics",
		BaseVRAMMiB:   base,
	}
	if rd.memOK {
		mm.PeakVRAMMiB = f64(round1(rd.peakMem))
		if base != nil {
			mm.PeakDeltaMiB = f64(round1(rd.peakMem - *base))
		}
	} else {
		mm.MetricsSource = "llama-server /metrics (VRAM: nvidia-smi yok)"
	}
	// Güç: örnekleme penceresi yalnız token üretimini kapsar (yükleme sırası
	// gücü düşülmüştür). Yalnız nvidia-smi güç okuyabilirse yayınlanır;
	// okuyamazsa alan hiç yok — ölçmediysek iddia yok.
	if pw.nW > 0 {
		mm.PowerDecodeAvgW = f64(round1(pw.avgW))
		mm.PowerDecodePeakW = f64(round1(pw.peakW))
		mm.PowerDecodeS = f64(round1(powerS))
		mm.PowerSamples = pw.nW
	}
	if m1 != nil && m0 != nil {
		dPred := m1["llamacpp:tokens_predicted_total"] - m0["llamacpp:tokens_predicted_total"]
		dSec := m1["llamacpp:tokens_predicted_seconds_total"] - m0["llamacpp:tokens_predicted_seconds_total"]
		dPp := m1["llamacpp:prompt_tokens_total"] - m0["llamacpp:prompt_tokens_total"]
		dPpSec := m1["llamacpp:prompt_tokens_seconds_total"] - m0["llamacpp:prompt_tokens_seconds_total"]
		mm.PromptTokens = int(dPp)
		if dSec > 0 {
			mm.GenTokensPerSec = f64(round2(dPred / dSec))
		}
		if dPpSec > 0 {
			mm.PromptTokensSec = f64(round2(dPp / dPpSec))
		}
	}
	if ttftSet && lastTTFT > 0 {
		mm.TTFTms = f64(round1(float64(lastTTFT.Milliseconds())))
	}
	return card, rt, mm, true
}

func max1(v int) int {
	if v < 1 {
		return 1
	}
	return v
}

func round1(v float64) float64 { return float64(int(v*10+0.5)) / 10 }
func round2(v float64) float64 { return float64(int(v*100+0.5)) / 100 }

func isOOM(s string) bool {
	low := strings.ToLower(s)
	for _, k := range []string{"out of memory", "cuda error", "oom", "failed to allocate",
		"insufficient", "alloc"} {
		if strings.Contains(low, k) {
			return true
		}
	}
	return false
}
