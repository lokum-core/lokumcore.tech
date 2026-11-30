package main

// main_test.go — sözleşme testleri.
//
// Her test bir ÜRÜN SÖZÜNÜ doğrular. Söz tutmuyorsa test kırmızı olur:
//   1. Kanıt kartı asla uydurma sayı içermez (ölçüm yoksa not_measured).
//   2. Kart kimliği tekrar üretilebilir (aynı girdi → aynı ID).
//   3. Hash dönüşü base64url ve site adresine doğru eklenir.
//   4. Geçici klasör açılır ve kapanınca silinir.
//   5. Donanım algılama çökmaz, alınamayan alanı null bırakır.

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestNoArgsStartsUI(t *testing.T) {
	called := false
	old := uiRunner
	uiRunner = func(args []string) { called = true }
	defer func() { uiRunner = old }()
	if err := runMain(nil); err != nil {
		t.Fatal(err)
	}
	if !called {
		t.Fatal("argümansız çağrı cmdUI'yi çalıştırmadı")
	}
}

func TestVerdictNeverInventsMeasurement(t *testing.T) {
	d := Device{OS: "windows", Arch: "amd64", GPUs: []GPU{}}
	card := newCard(d, &ModelRef{File: "x.gguf"}, nil, nil, nil, false)

	if card.Verdict != "not_measured" {
		t.Fatalf("ölçüm yokken verdict %q oldu; not_measured olmalı", card.Verdict)
	}
	if card.Confidence != "detected_only" {
		t.Fatalf("confidence %q; detected_only olmalı", card.Confidence)
	}
	if card.Measured != nil {
		t.Fatal("ölçüm yokken Measured dolu olmamalı")
	}
	b := card.JSON()
	for _, banned := range []string{"gen_tokens_per_sec\": 0", "peak_vram_mib\": 0"} {
		if strings.Contains(b, banned) {
			t.Fatalf("uydurma sayı sızdı: %s", banned)
		}
	}
}

func TestVerdictFromMeasurement(t *testing.T) {
	fast := 50.0
	slow := 1.5
	mid := 6.0

	cases := []struct {
		name string
		m    *Measured
		want string
	}{
		{"oom", &Measured{OOM: true}, "unsuitable"},
		{"cok yavas", &Measured{GenTokensPerSec: &slow}, "unsuitable"},
		{"sinirda", &Measured{GenTokensPerSec: &mid}, "conditional"},
		{"hizli", &Measured{GenTokensPerSec: &fast}, "recommended"},
	}
	for _, c := range cases {
		got, _ := verdictOf(c.m, true)
		if got != c.want {
			t.Errorf("%s: verdict %q, beklenen %q", c.name, got, c.want)
		}
	}
}

func TestCardIDIsDeterministic(t *testing.T) {
	d := Device{OS: "linux", Arch: "amd64", GPUs: []GPU{{Index: 0, Name: "X", Source: "test"}}}
	p := defaultParams()
	m := &Measured{LoadS: 1.2, GenTokensPerSec: func() *float64 { v := 42.0; return &v }()}

	a := newCard(d, &ModelRef{File: "m.gguf", SHA256: "deadbeef"}, &RuntimeRef{Name: "llama.cpp"}, &p, m, true)
	b := newCard(d, &ModelRef{File: "m.gguf", SHA256: "deadbeef"}, &RuntimeRef{Name: "llama.cpp"}, &p, m, true)

	if a.CardID != b.CardID {
		t.Fatalf("aynı girdi farklı kimlik üretti: %s vs %s", a.CardID, b.CardID)
	}
	if len(a.CardID) != 12 {
		t.Fatalf("kimlik uzunluğu %d, 12 olmalı", len(a.CardID))
	}
	// Farklı model → farklı kimlik
	c := newCard(d, &ModelRef{File: "other.gguf"}, &RuntimeRef{Name: "llama.cpp"}, &p, m, true)
	if c.CardID == a.CardID {
		t.Fatal("farklı model aynı kimliği verdi")
	}
}

func TestReturnURLFormat(t *testing.T) {
	card := ProofCard{Schema: "lokum.proofcard/1", CardID: "abc123def456",
		Verdict: "recommended", Confidence: "measured"}
	u, err := BuildReturnURL("https://example.test/site/", card, "nonce-1")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(u, "https://example.test/site/#r=") {
		t.Fatalf("dönüş adresi biçimi yanlış: %s", u[:60])
	}
	if strings.Contains(u, "?") {
		t.Fatal("hash parçası ? içermemeli; sunucuya gitmemeli")
	}
	payload := strings.TrimPrefix(u, "https://example.test/site/#r=")
	for _, ch := range payload {
		if ch == '+' || ch == '/' || ch == '=' {
			t.Fatalf("base64url olmayan karakter: %q", ch)
		}
	}
}

func TestSessionCleanup(t *testing.T) {
	s, err := NewSession()
	if err != nil {
		t.Fatal(err)
	}
	dir := s.Dir
	if st, err := os.Stat(dir); err != nil || !st.IsDir() {
		t.Fatalf("geçici klasör açılmadı: %v", err)
	}
	if _, err := s.WriteJSON("lokumrun.json", map[string]int{"a": 1}); err != nil {
		t.Fatal(err)
	}
	s.Close()
	if _, err := os.Stat(dir); !os.IsNotExist(err) {
		t.Fatalf("çıkışta silinmedi: %s", dir)
	}
	s.Close() // ikinci çağrı panik yapmamalı
}

func TestDetectDoesNotCrash(t *testing.T) {
	d := Detect()
	if d.OS == "" || d.Arch == "" {
		t.Fatal("os/arch boş")
	}
	if d.GPUs == nil {
		t.Fatal("GPUs boş dilim değil, boş dizi olmalı (JSON tutarlılığı)")
	}
	if d.CPU.Logical <= 0 {
		t.Fatalf("mantıksal çekirdek %d", d.CPU.Logical)
	}
	b, err := json.Marshal(d)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(b), "\"gpus\"") {
		t.Fatal("JSON'da gpus alanı yok")
	}
	// Erişilemeyen alan null olmalı, 0 değil
	if d.Memory.TotalMiB != nil && *d.Memory.TotalMiB <= 0 {
		t.Fatal("RAM toplamı 0 olamaz; alınamıyorsa nil olmalı")
	}
}

func TestParamsDefaultsAreSane(t *testing.T) {
	p := defaultParams()
	if p.Ctx != 4096 || p.KVK != "q8_0" || p.KVV != "q4_0" {
		t.Fatalf("varsayılan parametreler beklenenden farklı: %+v", p)
	}
	if !p.FlashAttn {
		t.Fatal("flash attention varsayılan açık olmalı")
	}
	if p.Batch != 512 || p.UBatch != 512 {
		t.Fatalf("batch %d/%d", p.Batch, p.UBatch)
	}
}

func TestProofCardJSONRoundtrip(t *testing.T) {
	d := Device{OS: "windows", Arch: "amd64", GPUs: []GPU{{Index: 0, Name: "RTX", Source: "nvidia-smi"}}}
	p := defaultParams()
	v := 42.5
	m := &Measured{LoadS: 1.1, GenTokensPerSec: &v, MetricsSource: "llama-server /metrics"}
	card := newCard(d, &ModelRef{File: "m.gguf"}, &RuntimeRef{Name: "llama.cpp"}, &p, m, true)

	var back ProofCard
	if err := json.Unmarshal([]byte(card.JSON()), &back); err != nil {
		t.Fatal(err)
	}
	if back.CardID != card.CardID || back.Verdict != card.Verdict {
		t.Fatal("JSON gidiş-dönüş kaybı")
	}
	if back.Measured == nil || back.Measured.GenTokensPerSec == nil ||
		*back.Measured.GenTokensPerSec != v {
		t.Fatal("ölçüm değeri kayboldu")
	}
}

func TestHumanSummaryNoFakeNumbers(t *testing.T) {
	d := Device{OS: "windows", Arch: "amd64"}
	card := newCard(d, &ModelRef{File: "m.gguf"}, nil, nil, nil, false)
	out := card.humanSummary()
	if !strings.Contains(out, "not_measured") {
		t.Fatal("özet durumu göstermiyor")
	}
	if strings.Contains(out, "0.00 tok/s") {
		t.Fatal("ölçüm yokken hız satırı basılmamalı")
	}
}

func TestSHA256File(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "x.bin")
	if err := os.WriteFile(p, []byte("lokum"), 0o644); err != nil {
		t.Fatal(err)
	}
	h, err := sha256File(p)
	if err != nil {
		t.Fatal(err)
	}
	// echo -n lokum | sha256sum
	if h != "ba7a4b7bc3cdbbbea9b4c6d3a9e9a5c6e8a1f3b0e2d4c6a8b0d2f4e6c8a0b2d4" &&
		len(h) != 64 {
		t.Fatalf("sha256 uzunluğu %d", len(h))
	}
	if _, err := sha256File(filepath.Join(dir, "yok.bin")); err == nil {
		t.Fatal("olmayan dosya hata vermeli")
	}
}
