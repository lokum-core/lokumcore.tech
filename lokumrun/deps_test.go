package main

// deps_test.go — indirme katmanının sözleşmesi.
//
// En pahalı hata burada sessiz olur: araç, sitenin yayınladığı dosyadan BAŞKA bir
// dosyayı indirirse, ölçüm ile panelin iddiası ayrışır ve kimse fark etmez. Bu
// yüzden sabitler burada serbest bırakılmıyor; yayınlanan manifestoyla karşılaştırılıyor.

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func newTestCache(t *testing.T) *depCache {
	t.Helper()
	return &depCache{root: t.TempDir(), jobs: map[string]*depJob{}, stop: map[string]context.CancelFunc{}}
}

func TestCacheDirHonoursEnv(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("LOKUM_CACHE", dir)
	if got := cacheDir(); got != dir {
		t.Fatalf("LOKUM_CACHE yok sayıldı: %q != %q", got, dir)
	}
}

// TestModelPinMatchesPublishedMirror — aracın indirdiği dosya ile sitenin
// pinlediği dosya aynı olmak zorunda (ad, bayt, özet).
func TestModelPinMatchesPublishedMirror(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("..", "data", "model_mirror.json"))
	if err != nil {
		t.Skip("data/model_mirror.json okunamadı (araç tek başına mı derleniyor?):", err)
	}
	var mm struct {
		Files []struct {
			File       string `json:"file"`
			SHA256     string `json:"sha256"`
			SizeBytes  int64  `json:"size_bytes"`
			DownloadURL string `json:"download_url"`
			License    string `json:"license"`
		} `json:"files"`
	}
	if err := json.Unmarshal(raw, &mm); err != nil {
		t.Fatal(err)
	}
	if len(mm.Files) == 0 {
		t.Fatal("yayınlanmış model yok")
	}
	pub := mm.Files[0]
	if pub.License != "apache-2.0" && pub.License != "mit" {
		t.Fatalf("yeniden dağıtımı kapalı lisans yayınlanmış: %s", pub.License)
	}

	items := depCatalog()
	var found *depItem
	for i := range items {
		if items[i].Kind == "model" {
			found = &items[i]
			break
		}
	}
	if found == nil {
		t.Fatal("katalogda model paketi yok")
	}
	if len(found.Parts) != 1 {
		t.Fatalf("model paketi tek dosya olmalı, %d", len(found.Parts))
	}
	p := found.Parts[0]
	if p.File != pub.File {
		t.Errorf("dosya adı sapması: araç %q, yayın %q (GitHub asset adları büyük/küçük harfe duyarlı)", p.File, pub.File)
	}
	if p.Size != pub.SizeBytes {
		t.Errorf("bayt sapması: araç %d, yayın %d", p.Size, pub.SizeBytes)
	}
	if !strings.EqualFold(found.SHA256, pub.SHA256) {
		t.Errorf("özet sapması: araç %s, yayın %s", found.SHA256, pub.SHA256)
	}
	if !strings.EqualFold(p.URL, pub.DownloadURL) {
		t.Errorf("URL sapması: araç %q, yayın %q", p.URL, pub.DownloadURL)
	}
}

func TestDepCatalogSane(t *testing.T) {
	seen := map[string]bool{}
	for _, it := range depCatalog() {
		if seen[it.ID] {
			t.Fatalf("yinelenen paket id: %s", it.ID)
		}
		seen[it.ID] = true
		if it.Label == "" || len(it.Parts) == 0 {
			t.Fatalf("%s: etiket/parça eksik", it.ID)
		}
		for _, p := range it.Parts {
			if !strings.HasPrefix(p.URL, "https://") {
				t.Errorf("%s: https dışında indirme: %s", it.ID, p.URL)
			}
			if !strings.Contains(p.URL, "github.com/lokum-core/") &&
				!strings.Contains(p.URL, "github.com/ggml-org/llama.cpp/") {
				t.Errorf("%s: beklenmeyen kaynak %s", it.ID, p.URL)
			}
			if p.Size <= 0 {
				t.Errorf("%s/%s: boyut bildirilmemiş", it.ID, p.File)
			}
		}
		if it.Kind == "llama" && it.NeedsOS != "windows" {
			t.Errorf("%s: llama paketi platform sınırsız; asset adları windows'a özel", it.ID)
		}
	}
}

func TestUnzipRejectsTraversal(t *testing.T) {
	zipPath := filepath.Join(t.TempDir(), "evil.zip")
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	w, err := zw.Create("../escape.txt")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := w.Write([]byte("zarar")); err != nil {
		t.Fatal(err)
	}
	zw.Close()
	if err := os.WriteFile(zipPath, buf.Bytes(), 0o644); err != nil {
		t.Fatal(err)
	}
	out := t.TempDir()
	if _, err := unzipTo(zipPath, out); err == nil {
		t.Fatal("path traversal kabul edildi")
	}
	if _, err := os.Stat(filepath.Join(filepath.Dir(out), "escape.txt")); err == nil {
		t.Fatal("hedef klasör dışına dosya yazıldı")
	}
}

func TestUnzipExtractsAndKeepsLayout(t *testing.T) {
	dir := t.TempDir()
	zipPath := filepath.Join(dir, "ok.zip")
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for _, name := range []string{"llama-server.exe", "sub/ggml-cuda.dll"} {
		w, err := zw.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		w.Write([]byte("x"))
	}
	zw.Close()
	os.WriteFile(zipPath, buf.Bytes(), 0o644)

	out := filepath.Join(dir, "x")
	n, err := unzipTo(zipPath, out)
	if err != nil {
		t.Fatal(err)
	}
	if n != 2 {
		t.Fatalf("2 dosya beklenirdi, %d", n)
	}
	if _, err := os.Stat(filepath.Join(out, "sub", "ggml-cuda.dll")); err != nil {
		t.Fatal("alt klasör açılmadı:", err)
	}
}

func TestCleanFreesBytesAndResetsJobs(t *testing.T) {
	c := newTestCache(t)
	if err := os.MkdirAll(filepath.Join(c.root, "llama-cuda"), 0o755); err != nil {
		t.Fatal(err)
	}
	payload := bytes.Repeat([]byte("a"), 4096)
	for _, p := range []string{"model.gguf", "llama-cuda/llama-server.exe"} {
		if err := os.WriteFile(filepath.Join(c.root, filepath.FromSlash(p)), payload, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	c.set("model-q15b", func(j *depJob) { j.Status = "ready" })

	freed, err := c.clean()
	if err != nil {
		t.Fatal(err)
	}
	if freed < 2*int64(len(payload)) {
		t.Fatalf("silinen bayt eksik raporlandı: %d", freed)
	}
	ents, err := os.ReadDir(c.root)
	if err != nil {
		t.Fatal(err)
	}
	if len(ents) != 0 {
		t.Fatalf("cache boşalmadı: %d girdi kaldı", len(ents))
	}
	if j := c.job("model-q15b"); j != nil {
		t.Fatal("temizlik sonrası eski iş durumu kalmamalı")
	}
}

func TestDownloadVerifiesLengthAndResumesNothing(t *testing.T) {
	body := bytes.Repeat([]byte("lokum"), 512)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, ".404") {
			http.NotFound(w, r)
			return
		}
		w.Write(body)
	}))
	defer srv.Close()

	c := newTestCache(t)
	c.set("t", func(j *depJob) {})
	dest := filepath.Join(c.root, "blob.bin")

	if err := c.download(context.Background(), depPart{URL: srv.URL + "/blob", File: "blob.bin", Size: int64(len(body))}, dest, "t", func(string) {}); err != nil {
		t.Fatal(err)
	}
	if st, err := os.Stat(dest); err != nil || st.Size() != int64(len(body)) {
		t.Fatalf("dosya eksik: %v", err)
	}
	if _, err := os.Stat(dest + ".part"); !os.IsNotExist(err) {
		t.Fatal(".part dosyası bırakıldı")
	}

	// Yanlış beklenen boyut → hata, yarım dosya bırakılmaz.
	err := c.download(context.Background(), depPart{URL: srv.URL + "/blob", File: "other.bin", Size: 999999}, filepath.Join(c.root, "other.bin"), "t2", func(string) {})
	if err == nil {
		t.Fatal("eksik indirme sessiz geçti")
	}

	// HTTP hatası görünür olmalı.
	err = c.download(context.Background(), depPart{URL: srv.URL + "/missing.404", File: "x.bin"}, filepath.Join(c.root, "x.bin"), "t3", func(string) {})
	if err == nil || !strings.Contains(err.Error(), "404") {
		t.Fatalf("HTTP durumu kaybolmuş: %v", err)
	}
}

func TestCancelUnknownJob(t *testing.T) {
	c := newTestCache(t)
	if err := c.cancel("yok-boyle-bir-sey"); err == nil {
		t.Fatal("olmayan iş için iptal başarılı sayıldı")
	}
	if err := c.pull("yok-boyle-bir-sey", func(string) {}); err == nil {
		t.Fatal("bilinmeyen paket kabul edildi")
	}
}

func TestCacheLlamaFindsDownloadedBinary(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("LOKUM_CACHE", dir)
	name := "llama-server"
	if os.PathSeparator == '\\' {
		name += ".exe"
	}
	p := filepath.Join(dir, "llama-cuda", name)
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte("bin"), 0o755); err != nil {
		t.Fatal(err)
	}
	if got := cacheLlama("llama-cuda"); got != p {
		t.Fatalf("indilen llama bulunamadı: %q", got)
	}
	if got := cacheLlama("llama-cpu"); got != "" {
		t.Fatalf("olmayan paket bulundu: %q", got)
	}
	if bins := llamaBinaries(); len(bins) != 1 || bins[0] != p {
		t.Fatalf("findLlamaServer'ın gördüğü liste yanlış: %v", bins)
	}
}
