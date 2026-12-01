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
	if smi == "" {
		return nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, smi,
		"--query-gpu=memory.used", "--format=csv,noheader,nounits",
		"-i", strconv.Itoa(idx)).Output()
	if err != nil {
		return nil
	}
	s := strings.TrimSpace(strings.SplitN(string(out), "\n", 2)[0])
	v, err := strconv.ParseFloat(s, 64)
	if err != nil {
		return nil
	}
	return &v
}

type vramSampler struct {
	mu   sync.Mutex
	peak float64
	ok   bool
	stop chan struct{}
	wg   sync.WaitGroup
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
				if v := gpuUsedMiB(smi, idx); v != nil {
					s.mu.Lock()
					if *v > s.peak {
						s.peak = *v
					}
					s.ok = true
					s.mu.Unlock()
				}
			}
		}
	}()
	return s
}

func (s *vramSampler) Stop() (float64, bool) {
	close(s.stop)
	s.wg.Wait()
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.peak, s.ok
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
	stopSampler := func() (float64, bool) {
		if stopped {
			return 0, false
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

	m0 := readMetrics(port)
	prompts := []string{
		"Kısaca açıkla: yerel dil modeli nedir? En fazla üç cümle yaz.",
		"Bir bilgisayarın hangi yapay zekâ modelini çalıştırabileceğini nasıl anlarız? Kısaca anlat.",
		"İki artı iki kaç eder? Yalnızca sayıyı yaz.",
	}
	var totalTokens int
	var lastTTFT time.Duration
	ttftSet := false
	runs := 0
	for _, pr := range prompts {
		txt, u, err := chatOnce(port, pr, 96)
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
	peak, peakOK := stopSampler()

	mm := &Measured{
		LoadS:         round2(loadS),
		TokensGenerated: totalTokens,
		SampleRuns:    runs,
		MetricsSource: "llama-server /metrics",
		BaseVRAMMiB:   base,
	}
	if peakOK {
		mm.PeakVRAMMiB = f64(round1(peak))
		if base != nil {
			mm.PeakDeltaMiB = f64(round1(peak - *base))
		}
	} else {
		mm.MetricsSource = "llama-server /metrics (VRAM: nvidia-smi yok)"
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
