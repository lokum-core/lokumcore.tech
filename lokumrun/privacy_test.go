package main

// privacy_test.go — kişisel veri sızıntısı testleri.
//
// Kanıt kartı paylaşılabilir bir artefakt (URL, dosya, repo, jüri sunumu).
// İçinde kullanıcı adı, ev klasörü ya da tam sürücü yolu bulunmamalı.
// Bu test bir kez gerçekten sızdığı için var.

import (
	"os"
	"strings"
	"testing"
)

func TestRedactPathHidesHome(t *testing.T) {
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		t.Skip("ev klasörü belirlenemedi")
	}

	cases := []string{
		home + string(os.PathSeparator) + "modeller" + string(os.PathSeparator) + "x.gguf",
		home + string(os.PathSeparator) + ".unsloth" + string(os.PathSeparator) + "llama.cpp",
	}
	for _, c := range cases {
		got := redactPath(c)
		if strings.Contains(strings.ToLower(got), strings.ToLower(home)) {
			t.Fatalf("ev klasörü sızdı: %q -> %q", c, got)
		}
		if !strings.HasPrefix(got, "~") {
			t.Fatalf("redakte edilmiş yol ~ ile başlamalı: %q -> %q", c, got)
		}
	}
}

func TestRedactPathLeavesOtherPaths(t *testing.T) {
	p := `D:\lokum-models\model.gguf`
	if got := redactPath(p); got != p {
		t.Fatalf("ev dışı yol değiştirilmemeli: %q -> %q", p, got)
	}
	if got := redactPath(""); got != "" {
		t.Fatalf("boş yol boş kalmalı, gördüm %q", got)
	}
}

func TestProofCardHasNoUsername(t *testing.T) {
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		t.Skip("ev klasörü yok")
	}
	// Ev klasörünün son bileşeni tipik olarak kullanıcı adıdır
	parts := strings.Split(strings.TrimRight(home, `/\`), string(os.PathSeparator))
	user := parts[len(parts)-1]
	if len(user) < 3 {
		t.Skip("kullanıcı adı çok kısa")
	}

	d := Device{OS: "windows", Arch: "amd64", GPUs: []GPU{}}
	p := defaultParams()
	model := &ModelRef{File: "m.gguf", Path: redactPath(home + `\models\m.gguf`)}
	rt := &RuntimeRef{Name: "llama.cpp", Path: redactPath(home + `\.unsloth\llama-server.exe`)}
	card := newCard(d, model, rt, &p, nil, false)

	js := strings.ToLower(card.JSON())
	if strings.Contains(js, strings.ToLower(user)) {
		t.Fatalf("kanıt kartı kullanıcı adını taşıyor (%q):\n%s", user, card.JSON())
	}
	if strings.Contains(js, strings.ToLower(home)) {
		t.Fatalf("kanıt kartı ev klasörünü taşıyor:\n%s", card.JSON())
	}
}
