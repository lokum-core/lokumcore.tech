package main

// session.go — geçici çalışma klasörü, kendini temizleme, protokol dönüşü.
//
// Kullanıcıya verilen söz (README ve sitede aynen yazar):
//   "Uygulama geçici bir çalışma klasörü açar ve çıkışta siler. İndirdiğiniz
//    dosyayı da çıkışta silmeyi dener; başarısız olursa .old olarak kalır."
//
// Söz tutulmazsa ürün itibarı gider; bu dosya sözün kodu.

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"syscall"
	"time"
)

type Session struct {
	Dir      string
	Nonce    string
	cleanup  []func()
	mu       sync.Mutex
	closed   bool
}

var (
	curSession *Session
	sessMu     sync.Mutex
)

func NewSession() (*Session, error) {
	dir, err := os.MkdirTemp("", "lokumrun-*")
	if err != nil {
		return nil, err
	}
	s := &Session{Dir: dir}
	sessMu.Lock()
	curSession = s
	sessMu.Unlock()
	s.installSignalHandler()
	s.sweepStale()
	return s, nil
}

func (s *Session) Path(name string) string {
	return filepath.Join(s.Dir, name)
}

func (s *Session) WriteJSON(name string, v any) (string, error) {
	p := s.Path(name)
	b, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return "", err
	}
	if err := os.WriteFile(p, b, 0o644); err != nil {
		return "", err
	}
	return p, nil
}

// Close — sıra: kendi kaydettiklerimizi sil, sonra klasörü.
func (s *Session) Close() {
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return
	}
	s.closed = true
	s.mu.Unlock()

	for i := len(s.cleanup) - 1; i >= 0; i-- {
		s.cleanup[i]()
	}
	if err := os.RemoveAll(s.Dir); err != nil {
		fmt.Fprintf(os.Stderr, "uyarı: geçici klasör silinemedi: %v\n", err)
		fmt.Fprintf(os.Stderr, "elle silebilirsiniz: %s\n", s.Dir)
	}
}

func (s *Session) installSignalHandler() {
	ch := make(chan os.Signal, 1)
	signal.Notify(ch, os.Interrupt, syscall.SIGTERM)
	go func() {
		<-ch
		fmt.Fprintln(os.Stderr, "\nkapatılıyor, geçici dosyalar siliniyor…")
		s.Close()
		os.Exit(130)
	}()
}

// sweepStale — beklenmedik çıkıştan kalan lokumrun-* klasörlerini süpür.
// Yalnız 12 saatten eski olanlara dokunur; eşzamanlı çalışan başka bir örneği öldürmez.
func (s *Session) sweepStale() {
	root := filepath.Dir(s.Dir)
	entries, err := os.ReadDir(root)
	if err != nil {
		return
	}
	for _, e := range entries {
		if !e.IsDir() || !strings.HasPrefix(e.Name(), "lokumrun-") {
			continue
		}
		full := filepath.Join(root, e.Name())
		if full == s.Dir {
			continue
		}
		info, err := e.Info()
		if err != nil {
			continue
		}
		if time.Since(info.ModTime()) > 12*time.Hour {
			_ = os.RemoveAll(full)
		}
	}
}

// SelfDeleteArmed — çalışan exe Windows'ta silinemez ama yeniden adlandırılabilir.
// Yönetici yetkisi gerekmez. Başarısız olursa sessizce geçer (söz: ".old kalır").
func (s *Session) SelfDeleteArmed() func() {
	exe, err := os.Executable()
	if err != nil || exe == "" {
		return func() {}
	}
	return func() {
		if envNoSelfDelete() {
			return
		}
		old := exe + ".old"
		_ = os.Remove(old)
		if err := os.Rename(exe, old); err != nil {
			return // çoğu durumda kilitli; sessiz geç
		}
		if runtime.GOOS == "windows" {
			// Bir sonraki açılışta .old temizlenir
			return
		}
		_ = os.Remove(old)
	}
}

func envNoSelfDelete() bool {
	return os.Getenv("LOKUMRUN_NO_SELF_DELETE") == "1"
}

// ---------------------------------------------------------------- protokol

// BuildReturnURL — sonucu tarayıcıya geri taşıyan adres.
// Hash parçası (#r=…) sunucuya HİÇ gönderilmez: GitHub Pages donanım verisini görmez.
func BuildReturnURL(siteURL string, card ProofCard, nonce string) (string, error) {
	payload := map[string]any{
		"v":      1,
		"nonce":  nonce,
		"card":   card,
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		return "", err
	}
	enc := base64.RawURLEncoding.EncodeToString(raw)
	if siteURL == "" {
		siteURL = "https://lokum-core.github.io/lokumcore.tech/"
	}
	sep := "#"
	if strings.Contains(siteURL, "#") {
		sep = "&"
	}
	url := siteURL + sep + "r=" + enc
	if len(url) > 32000 {
		return "", fmt.Errorf("sonuç çok büyük (%d bayt); dosya bırakma yolunu kullanın", len(url))
	}
	return url, nil
}

// BuildProtocolURL — lokumrun://verify?nonce=…&ctx=…&goal=…
func BuildProtocolURL(nonce string, p Params, goal string) string {
	u := fmt.Sprintf("lokumrun://verify?nonce=%s&ctx=%d&kvk=%s&kvv=%s&ngl=%d",
		nonce, p.Ctx, p.KVK, p.KVV, p.NGPULayers)
	if goal != "" {
		u += "&goal=" + goal
	}
	return u
}
