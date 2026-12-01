package main

// ui.go — yerel web arayüzü.
//
// Neden tarayıcı: uygulama sitesiyle AYNI tasarımı kullanır. Ayrı bir GUI
// çatısı (Electron/Tauri) 150 MB ekler ve üç işletim sisteminde ayrı paketleme
// ister; burada 40 KB HTML yeter ve sitenin bileşenleriyle birebir uyumlu kalır.

import (
	"context"
	"embed"
	"encoding/json"
	"fmt"
	"io/fs"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
)

//go:embed webui/*
var webUI embed.FS

type uiState struct {
	mu      sync.Mutex
	running bool
	last    *ProofCard
	log     []string
}

func (s *uiState) addLog(msg string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	ts := time.Now().Format("15:04:05")
	s.log = append(s.log, ts+"  "+msg)
	if len(s.log) > 200 {
		s.log = s.log[len(s.log)-200:]
	}
}

func (s *uiState) snapshot() map[string]any {
	s.mu.Lock()
	defer s.mu.Unlock()
	logs := make([]string, len(s.log))
	copy(logs, s.log)
	return map[string]any{
		"running": s.running,
		"log":     logs,
		"card":    s.last,
	}
}

func cmdUI(args []string) {
	addr := "127.0.0.1:0"
	openIt := true
	for i := 0; i < len(args); i++ {
		switch args[i] {
		case "--addr":
			if i+1 < len(args) {
				addr = args[i+1]
				i++
			}
		case "--no-open":
			openIt = false
		}
	}

	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		fmt.Fprintf(os.Stderr, "hata: --addr biçimi host:port olmalı: %v\n", err)
		os.Exit(2)
	}
	if port == "0" {
		p, err := freePort()
		if err != nil {
			fmt.Fprintf(os.Stderr, "hata: boş port bulunamadı: %v\n", err)
			os.Exit(2)
		}
		port = fmt.Sprint(p)
	}
	listen := net.JoinHostPort(host, port)

	st := &uiState{}
	st.addLog("arayüz hazır")

	mux := http.NewServeMux()

	sub, _ := fs.Sub(webUI, "webui")
	fileServer := http.FileServer(http.FS(sub))
	mux.Handle("/", fileServer)

	mux.HandleFunc("/api/device", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		d := Detect()
		json.NewEncoder(w).Encode(d)
	})

	mux.HandleFunc("/api/state", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		json.NewEncoder(w).Encode(st.snapshot())
	})

	// Model ve llama.cpp indirmesi: ölçümün iki girdisi de tek tıkla gelir.
	mux.HandleFunc("/api/deps", depsHandler)
	mux.HandleFunc("/api/deps/pull", depsPullHandler(st.addLog))
	mux.HandleFunc("/api/deps/cancel", depsCancelHandler())
	mux.HandleFunc("/api/deps/clean", depsCleanHandler(st.addLog))

	mux.HandleFunc("/api/measure", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "POST gerekli", http.StatusMethodNotAllowed)
			return
		}
		var req struct {
			Model       string `json:"model"`
			Ctx         int    `json:"ctx"`
			KVK         string `json:"kv_k"`
			KVV         string `json:"kv_v"`
			NGPULayers  int    `json:"ngl"`
			GPUs        string `json:"gpus"`
			TensorSplit string `json:"tensor_split"`
			LlamaServer string `json:"llama_server"`
			Nonce       string `json:"nonce"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		if req.Model == "" {
			http.Error(w, "model yolu gerekli", http.StatusBadRequest)
			return
		}
		if _, err := os.Stat(req.Model); err != nil {
			http.Error(w, "model bulunamadı: "+req.Model, http.StatusBadRequest)
			return
		}
		if req.Ctx <= 0 {
			req.Ctx = 4096
		}
		if req.KVK == "" {
			req.KVK = "q8_0"
		}
		if req.KVV == "" {
			req.KVV = "q4_0"
		}
		if req.NGPULayers == 0 {
			req.NGPULayers = 99
		}

		st.mu.Lock()
		if st.running {
			st.mu.Unlock()
			http.Error(w, "ölçüm zaten çalışıyor", http.StatusConflict)
			return
		}
		st.running = true
		st.mu.Unlock()

		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		p := defaultParams()
		p.Ctx, p.KVK, p.KVV, p.NGPULayers = req.Ctx, req.KVK, req.KVV, req.NGPULayers
		p.GPUs, p.TensorSplit = req.GPUs, req.TensorSplit

		st.addLog("donanım algılanıyor")
		d := Detect()
		st.addLog(fmt.Sprintf("%d GPU bulundu", len(d.GPUs)))
		st.addLog("model yükleniyor…")

		mref, rt, m, measured := Measure(&d, req.Model, p, req.LlamaServer, st.addLog)
		card := newCard(d, mref, rt, &p, m, measured)
		if req.Nonce != "" {
			card.Notes = append(card.Notes, "site nonce: "+req.Nonce)
		}

		st.mu.Lock()
		st.running = false
		st.last = &card
		st.mu.Unlock()

		if measured {
			st.addLog("ölçüm tamam: " + card.Verdict)
		} else {
			st.addLog("ölçüm yapılamadı: " + card.Verdict)
		}
		json.NewEncoder(w).Encode(card)
	})

	mux.HandleFunc("/api/card", func(w http.ResponseWriter, r *http.Request) {
		st.mu.Lock()
		c := st.last
		st.mu.Unlock()
		if c == nil {
			http.Error(w, "henüz kanıt kartı yok", http.StatusNotFound)
			return
		}
		u, err := BuildReturnURL("", *c, "")
		json.NewEncoder(w).Encode(map[string]any{
			"card": c, "return_url": u, "err": errOrNil(err),
		})
	})

	mux.HandleFunc("/api/quit", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte(`{"ok":true}`))
		go func() {
			time.Sleep(300 * time.Millisecond)
			sessMu.Lock()
			s := curSession
			sessMu.Unlock()
			if s != nil {
				s.Close()
			}
			os.Exit(0)
		}()
	})

	url := "http://" + listen + "/"
	fmt.Printf("Lokum Core yerel arayüz: %s\n", url)
	fmt.Println("Kapatmak için Ctrl+C ya da arayüzdeki \"Kapat\" düğmesi.")
	if openIt {
		if err := openBrowser(url); err != nil {
			fmt.Fprintf(os.Stderr, "Tarayıcı otomatik açılamadı: %v\n", err)
			fmt.Fprintf(os.Stderr, "Bu adresi tarayıcıya yapıştırın: %s\n", url)
		}
	}

	srv := &http.Server{Addr: listen, Handler: withNoCache(mux)}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	_ = ctx
	if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		fmt.Fprintf(os.Stderr, "sunucu hatası: %v\n", err)
		os.Exit(1)
	}
}

func withNoCache(h http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "no-referrer")
		h.ServeHTTP(w, r)
	})
}

func errOrNil(err error) any {
	if err == nil {
		return nil
	}
	return err.Error()
}

func init() {
	// Windows'ta arayüz kapanınca konsolun takılı kalmaması için
	_ = runtime.GOOS
	_ = exec.Command
	_ = filepath.Separator
	_ = strings.TrimSpace
}
