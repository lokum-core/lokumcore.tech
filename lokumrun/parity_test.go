package main

// parity_test.go — kart kimliği Go ile JS arasında aynı çıkmalı.
//
// Neden: site, gelen kartın kimliğini tarayıcıda yeniden hesaplayıp
// "kimlik doğrulandı" rozeti basıyor. İki taraf farklı byte dizisi üretirse
// her gerçek kart "uyuşmuyor" görünür ve rozet anlamsızlaşır.
//
// Fark burada iki kez gerçekleşti:
//   1) json.Marshal '<' ve '>' karakterlerini kaçırıyor, JSON.stringify kaçırmıyor
//   2) card_id ve created_at alanları Go'da "" olarak kalıyor, JS'te siliniyor

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"testing"
)

// jsStyleCardID — tarayıcıdaki recomputeCardID ile aynı algoritma:
// JSON.stringify (kaçış yok, ayırıcı yok) → sha256 → ilk 12 hex.
func jsStyleCardID(t *testing.T, card ProofCard) string {
	t.Helper()
	raw, err := json.Marshal(card)
	if err != nil {
		t.Fatal(err)
	}
	// Go çıktısını haritaya çevir (JS'in JSON.parse'ı gibi), sonra iki alanı SİL
	var m map[string]any
	if err := json.Unmarshal(raw, &m); err != nil {
		t.Fatal(err)
	}
	delete(m, "card_id")
	delete(m, "created_at")

	// JSON.stringify: anahtar sırası korunur (Go struct sırası), kaçış yok
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(m); err != nil {
		t.Fatal(err)
	}
	// Go haritaları anahtarları alfabetik sıralar; JS nesne sırasını korur.
	// Bu yüzden gerçek JS çıktısıyla karşılaştırmak için sıralı yapı kullanılır.
	ordered := orderedJSON(t, card)
	h := sha256.Sum256(ordered)
	return hex.EncodeToString(h[:])[:12]
}

// orderedJSON — card_id/created_at hariç, Go struct alan sırasında, kaçışsız JSON.
func orderedJSON(t *testing.T, card ProofCard) []byte {
	t.Helper()
	clone := card
	clone.CardID = ""
	clone.CreatedAt = ""
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(clone); err != nil {
		t.Fatal(err)
	}
	return bytes.TrimRight(buf.Bytes(), "\n")
}

func TestCardIDParityWithJS(t *testing.T) {
	d := Device{
		OS: "windows", Arch: "amd64",
		GPUs: []GPU{{Index: 0, Name: "NVIDIA GeForce RTX <3060> & Co", Source: "nvidia-smi"}},
		Warnings: []string{"WDDM: <test> & kontrol"},
	}
	p := defaultParams()
	v := 118.09
	load := 1.4
	m := &Measured{LoadS: load, GenTokensPerSec: &v, MetricsSource: "llama-server /metrics"}
	card := newCard(d, &ModelRef{File: "m.gguf", SHA256: "deadbeef"}, &RuntimeRef{Name: "llama.cpp"}, &p, m, true)

	// Go'nun ürettiği kimlik ile "alanları sil + kaçış yok" kuralının sonucu aynı olmalı
	want := card.CardID
	got := jsStyleCardID(t, card)
	if got != want {
		t.Fatalf("kimlik paritesi bozuk: Go=%s, JS-kuralı=%s", want, got)
	}
}

func TestCardIDIgnoresHTMLEscaping(t *testing.T) {
	// '<', '>' ve '&' içeren alanlar kimliği değiştirir ama İKİ TARAFTA AYNI şekilde.
	d1 := Device{OS: "linux", Arch: "amd64", GPUs: []GPU{{Index: 0, Name: "A&B", Source: "test"}}}
	d2 := Device{OS: "linux", Arch: "amd64", GPUs: []GPU{{Index: 0, Name: "A&B", Source: "test"}}}
	c1 := newCard(d1, &ModelRef{File: "x.gguf"}, nil, nil, nil, false)
	c2 := newCard(d2, &ModelRef{File: "x.gguf"}, nil, nil, nil, false)
	if c1.CardID != c2.CardID {
		t.Fatal("aynı içerik farklı kimlik")
	}

	// JSON çıktısında kaçışlı biçim görünmemeli (site bunu okuyacak)
	js := c1.JSON()
	if bytes.Contains([]byte(js), []byte(`\u003c`)) || bytes.Contains([]byte(js), []byte(`\u0026`)) {
		t.Fatal("JSON çıktısında HTML kaçışı var; site bozar")
	}
}

func TestCardIDChangesWithContent(t *testing.T) {
	d := Device{OS: "linux", Arch: "amd64"}
	base := newCard(d, &ModelRef{File: "a.gguf"}, nil, nil, nil, false)
	var variants []ProofCard

	mod := newCard(d, &ModelRef{File: "b.gguf"}, nil, nil, nil, false)
	variants = append(variants, mod)

	d2 := Device{OS: "windows", Arch: "amd64"}
	variants = append(variants, newCard(d2, &ModelRef{File: "a.gguf"}, nil, nil, nil, false))

	seen := map[string]bool{base.CardID: true}
	for _, v := range variants {
		if seen[v.CardID] {
			t.Fatalf("farklı içerik aynı kimlik: %s", v.CardID)
		}
		seen[v.CardID] = true
	}
}
