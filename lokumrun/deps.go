package main

// deps.go — model ve llama.cpp indirmesi.
//
// Neden: ölçümün iki girdisi var — model dosyası ve llama.cpp. Ziyaretçiden
// "D:\modeller\model.gguf yaz" beklemek, kuruluma kadar hiçbir şey ölçülememesi
// demekti. Buradaki akışta ikisi de tek tıkla geliyor:
//
//   - model: KENDİ release'ımızdan. Kataloğun SHA-256 pinini yayınladığımız dosyanın
//     kendi kopyası olduğu için, indirilen bayt ile panelin iddiası aynı dosyaya
//     dayanır; özet indirikten sonra tekrar doğrulanır.
//   - llama.cpp: resmî ggml-org sürümünden (sürüm sabitlenmiş). Üst akışlar dosya
//     özeti yayınlamadığı için "doğrulandı" demiyoruz; indirdikten sonra özeti
//     kendimiz hesaplayıp kanıt kartının notlarına yazıyoruz — hangi derlemeyle
//     ölçtüğümüz sonradan sorulabilsin.
//
// Her şey çalıştırılabilirin yanındaki lokum-cache/ klasörüne iner: görünür,
// taşınabilir, "Temizle" ile tek hamlede silinir. Kalıcı kurulum, kayıt defteri,
// servis, telemetri yok.

import (
	"archive/zip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"sync"
	"time"
)

// Sabitlenmiş llama.cpp sürümü. Değiştirirken webui'deki etiket de güncellenir.
const llamaPin = "b12887"

const ourRelease = "https://github.com/lokum-core/lokumcore.tech/releases/download/model-mirror-v1/"

type depPart struct {
	URL  string
	File string
	Size int64 // beklenen bayt; 0 ise Content-Length'a güvenilir
}

type depItem struct {
	ID       string
	Kind     string // model | llama
	Label    string
	Note     string
	Parts    []depPart
	SHA256   string // bizim pinimiz; boşsa doğrulama yapılmaz (üst akış özeti yayınlamıyor)
	OutDir   string // boşsa dosyalar cache köküne iner
	NeedsOS  string // boşsa her platform
	PostNote string
}

func depCatalog() []depItem {
	return []depItem{
		{
			ID:    "model-q15b",
			Kind:  "model",
			Label: "Qwen2.5-1.5B-Instruct · Q4_K_M",
			Note:  "Ölçümümüzü yaptığımız dosyanın kendi kopyası; özet kataloğun piniyle karşılaştırılır.",
			Parts: []depPart{{
				URL:  ourRelease + "Qwen2.5-1.5B-Instruct-Q4_K_M.gguf",
				File: "Qwen2.5-1.5B-Instruct-Q4_K_M.gguf",
				Size: 986048768,
			}},
			SHA256: "1adf0b11065d8ad2e8123ea110d1ec956dab4ab038eab665614adba04b6c3370",
		},
		{
			ID:      "llama-cuda",
			Kind:   "llama",
			Label:  "llama.cpp " + llamaPin + " · CUDA 12.4",
			Note:   "GPU hızını ölçmek için gereken derleme. Resmî ggml-org sürümü; özet kartın notuna yazılır.",
			NeedsOS: "windows",
			Parts: []depPart{
				{URL: "https://github.com/ggml-org/llama.cpp/releases/download/" + llamaPin + "/llama-" + llamaPin + "-bin-win-cuda-12.4-x64.zip",
					File: "llama-" + llamaPin + "-bin-win-cuda-12.4-x64.zip", Size: 371732618},
				{URL: "https://github.com/ggml-org/llama.cpp/releases/download/" + llamaPin + "/cudart-llama-bin-win-cuda-12.4-x64.zip",
					File: "cudart-llama-bin-win-cuda-12.4-x64.zip", Size: 391443627},
			},
			OutDir:   "llama-cuda",
			PostNote: "CUDA 12.4 çalışma zamanı gerekir (sürücü 550+).",
		},
		{
			ID:      "llama-cpu",
			Kind:   "llama",
			Label:  "llama.cpp " + llamaPin + " · CPU",
			Note:   "Yalnız CPU hızını ölçer; GPU sayısı üretmez. Deneme için küçük paket.",
			NeedsOS: "windows",
			Parts: []depPart{
				{URL: "https://github.com/ggml-org/llama.cpp/releases/download/" + llamaPin + "/llama-" + llamaPin + "-bin-win-cpu-x64.zip",
					File: "llama-" + llamaPin + "-bin-win-cpu-x64.zip", Size: 25430120},
			},
			OutDir:   "llama-cpu",
			PostNote: "Bu paketle ölçülen hız CPU hızıdır; panel GPU hızı iddia etmez.",
		},
	}
}

func depByID(id string) (*depItem, error) {
	for _, it := range depCatalog() {
		if it.ID == id {
			c := it
			return &c, nil
		}
	}
	return nil, fmt.Errorf("bilinmeyen paket: %s", id)
}

// ---------------------------------------------------------------- cache klasörü

// cacheDir — çalıştırılabilirin yanındaki lokum-cache. LOKUM_CACHE ile değiştirilebilir
// (testler ve taşınabilir kurulumlar için).
func cacheDir() string {
	if v := strings.TrimSpace(os.Getenv("LOKUM_CACHE")); v != "" {
		return v
	}
	exe, err := os.Executable()
	if err != nil || strings.TrimSpace(exe) == "" {
		wd, _ := os.Getwd()
		return filepath.Join(wd, "lokum-cache")
	}
	if real, err := filepath.EvalSymlinks(exe); err == nil && real != "" {
		exe = real
	}
	return filepath.Join(filepath.Dir(exe), "lokum-cache")
}

func (c *depCache) itemDir(it *depItem) string {
	if it.OutDir == "" {
		return c.root
	}
	return filepath.Join(c.root, it.OutDir)
}

// llamaBinaries — cache içindeki llama-server yolları; findLlamaServer kullanır.
func llamaBinaries() []string {
	c := &depCache{root: cacheDir()}
	var out []string
	for _, sub := range []string{"llama-cuda", "llama-cpu"} {
		for _, name := range []string{"llama-server.exe", "llama-server"} {
			p := filepath.Join(c.root, sub, name)
			if st, err := os.Stat(p); err == nil && !st.IsDir() {
				out = append(out, p)
			}
		}
	}
	// Zip'ler düz inmiş olabilir (OutDir'siz kurulumlar için ikinci şans).
	for _, name := range []string{"llama-server.exe", "llama-server"} {
		p := filepath.Join(c.root, name)
		if st, err := os.Stat(p); err == nil && !st.IsDir() {
			out = append(out, p)
		}
	}
	return out
}

// ---------------------------------------------------------------- iş durumu

type depJob struct {
	ID       string    `json:"id"`
	Status   string    `json:"status"` // queued | downloading | extracting | ready | error | canceled
	Phase    string    `json:"phase,omitempty"`
	Done     int64     `json:"done_bytes"`
	Total    int64     `json:"total_bytes"`
	Speed    float64   `json:"bytes_per_second,omitempty"`
	Err      string    `json:"error,omitempty"`
	Started  time.Time `json:"started_at"`
	Finished time.Time `json:"finished_at,omitempty"`
	Sha256   string    `json:"sha256,omitempty"` // indirdiğimiz dosyanın kendi özeti
	Match    *bool     `json:"pin_matches,omitempty"`
}

type depCache struct {
	root string
	mu   sync.Mutex
	jobs map[string]*depJob
	stop map[string]context.CancelFunc
	digs map[string]digHit
}

// digHit — bir dosya yolunun daha önce hesaplanmış özeti. 940 MB'lık modeli
// arayüz yoklamalarının herinde yeniden hash'lemek ekranı kilitlerdi.
type digHit struct {
	sum  string
	size int64
	mod  time.Time
}

var (
	depsOnce  sync.Once
	depsStore = &depCache{jobs: map[string]*depJob{}, stop: map[string]context.CancelFunc{}}
)

func deps() *depCache {
	depsOnce.Do(func() {
		depsStore.root = cacheDir()
	})
	return depsStore
}

func (c *depCache) job(id string) *depJob {
	c.mu.Lock()
	defer c.mu.Unlock()
	if j, ok := c.jobs[id]; ok {
		cp := *j
		return &cp
	}
	return nil
}

func (c *depCache) set(id string, f func(j *depJob)) {
	c.mu.Lock()
	defer c.mu.Unlock()
	j, ok := c.jobs[id]
	if !ok {
		j = &depJob{ID: id, Status: "queued", Started: time.Now()}
		c.jobs[id] = j
	}
	f(j)
}

func (c *depCache) addDone(id string, n int64) {	c.mu.Lock()
	defer c.mu.Unlock()
	if j, ok := c.jobs[id]; ok {
		j.Done += n
		if el := time.Since(j.Started).Seconds(); el > 0.4 {
			j.Speed = float64(j.Done) / el
		}
	}
}

// ---------------------------------------------------------------- görünüm

type depView struct {
	ID       string `json:"id"`
	Kind     string `json:"kind"`
	Label    string `json:"label"`
	Note     string `json:"note,omitempty"`
	Total    int64  `json:"total_bytes"`
	Available bool  `json:"available"`
	Reason   string `json:"reason,omitempty"`
	OnDisk   bool   `json:"on_disk"`
	Path     string `json:"path,omitempty"`
	SizeB    int64  `json:"size_bytes,omitempty"`
	SHA256   string `json:"sha256,omitempty"`
	Pin      string `json:"pin,omitempty"`
	Matches  *bool  `json:"pin_matches,omitempty"`
	Job      *depJob `json:"job,omitempty"`
	Files    []string `json:"files,omitempty"`
}

func dirBytes(dir string) (int64, int, error) {
	var total int64
	var n int
	err := filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if d.IsDir() {
			return nil
		}
		if st, err := d.Info(); err == nil {
			total += st.Size()
			n++
		}
		return nil
	})
	return total, n, err
}

// digest — dosyanın özetini, boyutu ve değişim zamanı aynı kaldığı sürece
// hatırlar. Ölçüm ekranı 1,2 saniyede bir yokladığı için 940 MB'lık dosyayı
// her seferinde hash'lemek arayüzü kilitlerdi.
func (c *depCache) digest(p string, st os.FileInfo) string {
	if h, ok := c.digGet(p); ok && h.size == st.Size() && h.mod.Equal(st.ModTime()) {
		return h.sum
	}
	sum, err := sha256File(p)
	if err != nil {
		return ""
	}
	c.mu.Lock()
	if c.digs == nil {
		c.digs = map[string]digHit{}
	}
	c.digs[p] = digHit{sum: sum, size: st.Size(), mod: st.ModTime()}
	c.mu.Unlock()
	return sum
}

func (c *depCache) digGet(p string) (digHit, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	h, ok := c.digs[p]
	return h, ok
}

// view — paketin diskteki hali + iş durumu. Ölçüm ekranı bunu tek istekte alır.
func (c *depCache) view() map[string]any {
	root := c.root
	items := depCatalog()
	views := make([]depView, 0, len(items))
	for _, it := range items {
		v := depView{ID: it.ID, Kind: it.Kind, Label: it.Label, Note: it.Note, Pin: it.SHA256, Available: true}
		for _, p := range it.Parts {
			v.Total += p.Size
		}
		if it.NeedsOS != "" && it.NeedsOS != runtime.GOOS {
			v.Available = false
			v.Reason = fmt.Sprintf("bu paket %s için; sen %s kullanıyorsun.", it.NeedsOS, runtime.GOOS)
		}
		dir := c.itemDir(&it)
		if it.Kind == "model" {
			p := filepath.Join(dir, it.Parts[0].File)
			if st, err := os.Stat(p); err == nil && !st.IsDir() {
				v.OnDisk, v.Path, v.SizeB = true, p, st.Size()
				if h := c.digest(p, st); h != "" {
					v.SHA256 = h
					if it.SHA256 != "" {
						ok := strings.EqualFold(h, it.SHA256)
						v.Matches = &ok
					}
				}
			}
		} else {
			bin := ""
			for _, name := range []string{"llama-server.exe", "llama-server"} {
				if st, err := os.Stat(filepath.Join(dir, name)); err == nil && !st.IsDir() {
					bin = filepath.Join(dir, name)
					break
				}
			}
			if bin != "" {
				v.OnDisk, v.Path = true, bin
				if b, n, err := dirBytes(dir); err == nil {
					v.SizeB, _ = b, n
					for _, e := range listTop(dir, 6) {
						v.Files = append(v.Files, e)
					}
				}
			}
		}
		if j := c.job(it.ID); j != nil {
			v.Job = j
		}
		views = append(views, v)
	}
	free, _ := freeSpace(root)
	total, files := c.diskUsage()
	return map[string]any{
		"cache_dir":      root,
		"items":          views,
		"cache_bytes":    total,
		"cache_files":    files,
		"disk_free_bytes": free,
		"platform":       runtime.GOOS + "/" + runtime.GOARCH,
		"llama_pin":      llamaPin,
	}
}

func (c *depCache) diskUsage() (int64, int) {
	if _, err := os.Stat(c.root); err != nil {
		return 0, 0
	}
	b, n, _ := dirBytes(c.root)
	return b, n
}

func listTop(dir string, max int) []string {
	ents, err := os.ReadDir(dir)
	if err != nil {
		return nil
	}
	out := make([]string, 0, max)
	for _, e := range ents {
		if len(out) >= max {
			break
		}
		out = append(out, e.Name())
	}
	sort.Strings(out)
	return out
}

// ---------------------------------------------------------------- indirme

var httpClient = &http.Client{Timeout: 0}

// pull — arka planda indirir. Aynı id için ikinci çağrı devam eden işi döndürür.
func (c *depCache) pull(id string, log func(string)) error {
	it, err := depByID(id)
	if err != nil {
		return err
	}
	if it.NeedsOS != "" && it.NeedsOS != runtime.GOOS {
		return fmt.Errorf("bu paket %s için; bu makine %s", it.NeedsOS, runtime.GOOS)
	}
	if j := c.job(id); j != nil && (j.Status == "downloading" || j.Status == "extracting" || j.Status == "queued") {
		return nil
	}
	if err := os.MkdirAll(c.itemDir(it), 0o755); err != nil {
		return err
	}

	ctx, cancel := context.WithCancel(context.Background())
	c.mu.Lock()
	c.jobs[id] = &depJob{ID: id, Status: "downloading", Started: time.Now(), Total: totalOf(it)}
	c.stop[id] = cancel
	c.mu.Unlock()

	log(fmt.Sprintf("indirme başladı: %s (%s)", it.Label, humanBytes(totalOf(it))))

	go func() {
		defer func() {
			c.mu.Lock()
			delete(c.stop, id)
			c.mu.Unlock()
			cancel()
		}()
		if err := c.run(ctx, it, log); err != nil {
			if errors.Is(err, context.Canceled) {
				c.set(id, func(j *depJob) { j.Status = "canceled"; j.Finished = time.Now(); j.Err = "" })
				log(id + " iptal edildi")
				return
			}
			c.set(id, func(j *depJob) { j.Status = "error"; j.Finished = time.Now(); j.Err = err.Error() })
			log("indirme hatası: " + err.Error())
			return
		}
		now := time.Now()
		c.set(id, func(j *depJob) { j.Status = "ready"; j.Finished = now; j.Phase = "" })
		log(fmt.Sprintf("hazır: %s", it.Label))
	}()
	return nil
}

func totalOf(it *depItem) int64 {
	var t int64
	for _, p := range it.Parts {
		t += p.Size
	}
	return t
}

func (c *depCache) run(ctx context.Context, it *depItem, log func(string)) error {
	dir := c.itemDir(it)
	var zips []string
	for _, p := range it.Parts {
		dest := filepath.Join(dir, p.File)
		c.set(it.ID, func(j *depJob) { j.Phase = filepath.Base(p.File) })
		if err := c.download(ctx, p, dest, it.ID, log); err != nil {
			return err
		}
		if strings.HasSuffix(strings.ToLower(p.File), ".zip") {
			zips = append(zips, dest)
			continue
		}
		if it.SHA256 != "" {
			h, err := sha256File(dest)
			if err != nil {
				return err
			}
			c.set(it.ID, func(j *depJob) {
				j.Sha256 = h
				ok := strings.EqualFold(h, it.SHA256)
				j.Match = &ok
			})
			if !strings.EqualFold(h, it.SHA256) {
				return fmt.Errorf("özet uyuşmuyor: beklenen %s, indirilen %s", it.SHA256[:12], h[:12])
			}
			log("özet doğrulandı: " + h[:16] + "…")
		}
	}
	for _, z := range zips {
		c.set(it.ID, func(j *depJob) { j.Status = "extracting"; j.Phase = "açılıyor: " + filepath.Base(z) })
		n, err := unzipTo(z, dir)
		if err != nil {
			return err
		}
		log(fmt.Sprintf("%d dosya açıldı (%s)", n, filepath.Base(z)))
		// Arşivi tutmak yer israfı; ölçüm için gereken şey açılmış hali.
		h, err := sha256File(z)
		if err == nil {
			c.set(it.ID, func(j *depJob) {
				if j.Sha256 == "" {
					j.Sha256 = h
				} else {
					j.Sha256 = j.Sha256 + "," + h
				}
			})
		}
		if err := os.Remove(z); err != nil {
			log("arşiv silinemedi: " + err.Error())
		}
	}
	if it.Kind == "llama" {
		bin := ""
		for _, name := range []string{"llama-server.exe", "llama-server"} {
			if st, err := os.Stat(filepath.Join(dir, name)); err == nil && !st.IsDir() {
				bin = filepath.Join(dir, name)
				break
			}
		}
		if bin == "" {
			return errors.New("arşiv içinde llama-server bulunamadı")
		}
		if runtime.GOOS != "windows" {
			_ = os.Chmod(bin, 0o755)
		}
	}
	return nil
}

func (c *depCache) download(ctx context.Context, p depPart, dest string, id string, log func(string)) error {
	if st, err := os.Stat(dest); err == nil && !st.IsDir() && p.Size > 0 && st.Size() == p.Size {
		log("zaten indirilmiş: " + filepath.Base(dest))
		c.addDone(id, p.Size)
		return nil
	}
	tmp := dest + ".part"
	f, err := os.OpenFile(tmp, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
	if err != nil {
		return err
	}
	defer f.Close()

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, p.URL, nil)
	if err != nil {
		return err
	}
	req.Header.Set("User-Agent", "lokumrun/"+toolVersion)
	res, err := httpClient.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return fmt.Errorf("%s → HTTP %d", filepath.Base(p.URL), res.StatusCode)
	}
	total := p.Size
	if total <= 0 && res.ContentLength > 0 {
		total = res.ContentLength
	}
	c.set(id, func(j *depJob) { j.Total = totalOf(&depItem{Parts: []depPart{p}}) })

	buf := make([]byte, 1<<20)
	var wrote int64
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		n, rerr := res.Body.Read(buf)
		if n > 0 {
			if _, werr := f.Write(buf[:n]); werr != nil {
				return werr
			}
			wrote += int64(n)
			c.addDone(id, int64(n))
		}
		if rerr == io.EOF {
			break
		}
		if rerr != nil {
			if ctxErr := ctx.Err(); ctxErr != nil {
				return ctxErr
			}
			return rerr
		}
	}
	if err := f.Sync(); err != nil {
		return err
	}
	f.Close()
	if total > 0 && wrote != total {
		return fmt.Errorf("%s eksik indi: %d / %d bayt", filepath.Base(dest), wrote, total)
	}
	if err := os.Rename(tmp, dest); err != nil {
		return err
	}
	return nil
}

// unzipTo — zip slip korumalı açma. Dönen sayı açılan dosya adedidir.
func unzipTo(zipPath, dir string) (int, error) {
	zr, err := zip.OpenReader(zipPath)
	if err != nil {
		return 0, err
	}
	defer zr.Close()
	cleanDir := filepath.Clean(dir)
	n := 0
	for _, f := range zr.File {
		name := filepath.Clean(filepath.FromSlash(f.Name))
		if name == ".." || strings.HasPrefix(name, ".."+string(os.PathSeparator)) || filepath.IsAbs(name) {
			return n, fmt.Errorf("arşivde güvensiz yol: %s", f.Name)
		}
		target := filepath.Join(cleanDir, name)
		if !strings.HasPrefix(target, cleanDir+string(os.PathSeparator)) && target != cleanDir {
			return n, fmt.Errorf("arşiv dışına taşma: %s", f.Name)
		}
		if f.FileInfo().IsDir() {
			if err := os.MkdirAll(target, 0o755); err != nil {
				return n, err
			}
			continue
		}
		if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
			return n, err
		}
		rc, err := f.Open()
		if err != nil {
			return n, err
		}
		out, err := os.OpenFile(target, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
		if err != nil {
			rc.Close()
			return n, err
		}
		_, err = io.Copy(out, rc)
		rc.Close()
		out.Close()
		if err != nil {
			return n, err
		}
		if runtime.GOOS != "windows" {
			_ = os.Chmod(target, f.Mode().Perm()|0o100)
		}
		n++
	}
	return n, nil
}

// cancel — devam eden indirmeyi durdurur, yarım dosyayı siler.
func (c *depCache) cancel(id string) error {
	c.mu.Lock()
	stop, ok := c.stop[id]
	c.mu.Unlock()
	if !ok {
		return errors.New("devam eden indirme yok")
	}
	stop()
	it, err := depByID(id)
	if err == nil {
		dir := c.itemDir(it)
		for _, p := range it.Parts {
			_ = os.Remove(filepath.Join(dir, p.File+".part"))
		}
	}
	return nil
}

// clean — cache'i boşaltır. Silinmeden önce duran indirmeleri iptal eder.
func (c *depCache) clean() (int64, error) {
	c.mu.Lock()
	stops := make([]context.CancelFunc, 0, len(c.stop))
	for _, s := range c.stop {
		stops = append(stops, s)
	}
	c.mu.Unlock()
	for _, s := range stops {
		s()
	}
	time.Sleep(150 * time.Millisecond)

	freed, _, err := dirBytes(c.root)
	if err != nil {
		return 0, err
	}
	if entries, err := os.ReadDir(c.root); err == nil {
		for _, e := range entries {
			if err := os.RemoveAll(filepath.Join(c.root, e.Name())); err != nil {
				return freed, err
			}
		}
	} else if !os.IsNotExist(err) {
		return 0, err
	}
	c.mu.Lock()
	c.jobs = map[string]*depJob{}
	c.mu.Unlock()
	return freed, nil
}

// ---------------------------------------------------------------- yardımcılar

func humanBytes(b int64) string {
	const unit = 1024
	if b < unit {
		return fmt.Sprintf("%d B", b)
	}
	v := float64(b)
	units := []string{"KiB", "MiB", "GiB", "TiB"}
	i := -1
	for v >= unit && i < len(units)-1 {
		v /= unit
		i++
	}
	return fmt.Sprintf("%.1f %s", v, units[i])
}

// depsHandler — /api/deps: paket listesi + disk durumu + iş ilerlemesi.
func depsHandler(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	_ = json.NewEncoder(w).Encode(deps().view())
}

// depsPullHandler — /api/deps/pull {"id":"model-q15b"}
func depsPullHandler(log func(string)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "POST gerekli", http.StatusMethodNotAllowed)
			return
		}
		var req struct{ ID string `json:"id"` }
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		if err := deps().pull(req.ID, log); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "job": deps().job(req.ID)})
	}
}

// depsCancelHandler — /api/deps/cancel {"id": "..."}
func depsCancelHandler() http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "POST gerekli", http.StatusMethodNotAllowed)
			return
		}
		var req struct{ ID string `json:"id"` }
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		if err := deps().cancel(req.ID); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": true})
	}
}

// depsCleanHandler — /api/deps/clean: cache'i boşaltır, kaç bayt silindiğini söyler.
func depsCleanHandler(log func(string)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "POST gerekli", http.StatusMethodNotAllowed)
			return
		}
		freed, err := deps().clean()
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		log(fmt.Sprintf("temizlendi: %s silindi", humanBytes(freed)))
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "freed_bytes": freed})
	}
}
