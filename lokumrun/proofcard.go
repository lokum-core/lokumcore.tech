package main

// proofcard.go — kanıt kartı ve yardımcılar.

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"strings"
)

const toolVersion = "1.3.0"

// sha256File — model dosyasının kimliği. Kart bununla "hangi tam artefakt
// ölçüldü" sorusunu yanıtlar; aynı SHA ile aynı dosya doğrulanabilir.
func sha256File(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

// verdict — kartın kararı. Ölçüm yoksa "not_measured"; asla uydurma karar yok.
func verdictOf(m *Measured, measured bool) (string, []string) {
	var notes []string
	if !measured {
		return "not_measured", []string{"ölçüm yapılmadı: model veya llama.cpp bulunamadı"}
	}
	if m == nil {
		return "not_measured", []string{"ölçüm kaydı yok"}
	}
	if m.OOM {
		notes = append(notes, "bellek yetersizliği: bu bağlamda çalışmıyor")
		return "unsuitable", notes
	}
	if m.GenTokensPerSec != nil && *m.GenTokensPerSec < 3 {
		notes = append(notes, fmt.Sprintf("üretim hızı çok düşük (%.1f t/s)", *m.GenTokensPerSec))
		return "unsuitable", notes
	}
	if m.GenTokensPerSec != nil && *m.GenTokensPerSec < 10 {
		notes = append(notes, fmt.Sprintf("üretim hızı sınırda (%.1f t/s)", *m.GenTokensPerSec))
		return "conditional", notes
	}
	if m.PeakDeltaMiB != nil && *m.PeakDeltaMiB > 0 {
		notes = append(notes, "tepe bellek ölçüldü")
	}
	return "recommended", notes
}

func newCard(d Device, model *ModelRef, rt *RuntimeRef, p *Params, m *Measured, measured bool) ProofCard {
	v, notes := verdictOf(m, measured)
	c := ProofCard{
		Schema:    "lokum.proofcard/1",
		CreatedAt: nowISO(),
		Device:    d,
		Model:     model,
		Runtime:   rt,
		Params:    p,
		Measured:  m,
		Verdict:   v,
		Notes:     notes,
		Tool: ToolRef{
			Name: "lokumrun", Version: toolVersion,
			OS: d.OS, Arch: d.Arch,
		},
	}
	if measured && m != nil && m.ErrorMessage == "" {
		c.Confidence = "measured"
	} else {
		c.Confidence = "detected_only"
	}
	c.CardID = cardID(c)
	return c
}

// cardID — kartın içeriğinden türetilen kısa kimlik (ilk 12 hex).
// Aynı girdi aynı kimliği verir → kartlar tekrar üretilebilir.
func cardID(c ProofCard) string {
	clone := c
	clone.CardID = ""
	clone.CreatedAt = ""
	// json.Marshal '<', '>' ve '&' karakterlerini \u003c biçiminde kaçırır;
	// JS'teki JSON.stringify kaçırmaz. Kimliğin iki tarafta aynı çıkması için
	// burada kaçışı kapatıyoruz — aksi halde site "kimlik uyuşmuyor" der.
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(clone)
	raw := bytes.TrimRight(buf.Bytes(), "\n")
	h := sha256.Sum256(raw)
	return hex.EncodeToString(h[:])[:12]
}

// JSON — kartın dosyaya yazılan biçimi.
//
// HTML kaçışı KAPALI: kimlik hesabı kaçışsız byte dizisi üzerinden yapılıyor;
// dosyanın kendisi de aynı biçimde olmazsa "dosyayı hash'le" diyen bir denetçi
// farklı sonuç bulur. JSON kaçışı zaten anlamsal olarak saydamdır.
func (c ProofCard) JSON() string {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", "  ")
	_ = enc.Encode(c)
	return strings.TrimRight(buf.String(), "\n")
}

// humanSummary — terminal çıktısı. Sayı yoksa "—" yazar, uydurmaz.
func (c ProofCard) humanSummary() string {
	var b strings.Builder
	fmt.Fprintf(&b, "Lokum Core — Çalıştırma Kanıt Kartı  %s\n", c.CardID)
	fmt.Fprintf(&b, "  Durum        : %s (%s)\n", c.Verdict, c.Confidence)
	fmt.Fprintf(&b, "  Zaman        : %s\n", c.CreatedAt)
	fmt.Fprintf(&b, "  Sistem       : %s %s / %s\n", c.Device.OS, c.Device.OSVersion, c.Device.Arch)

	if c.Device.CPU.Name != "" {
		fmt.Fprintf(&b, "  CPU          : %s (%d mantıksal)\n", c.Device.CPU.Name, c.Device.CPU.Logical)
	}
	if c.Device.Memory.TotalMiB != nil {
		fmt.Fprintf(&b, "  RAM          : %.1f GiB toplam, %.1f GiB boş  [%s]\n",
			*c.Device.Memory.TotalMiB/1024, valOr0(c.Device.Memory.FreeMiB)/1024, c.Device.Memory.Source)
	}
	for _, g := range c.Device.GPUs {
		vram := "—"
		if g.VRAMTotalMiB != nil {
			vram = fmt.Sprintf("%.0f MiB", *g.VRAMTotalMiB)
		}
		free := "—"
		if g.VRAMFreeMiB != nil {
			free = fmt.Sprintf("%.0f MiB", *g.VRAMFreeMiB)
		}
		fmt.Fprintf(&b, "  GPU %d        : %s | toplam %s | boş %s | sürücü %s | %s\n",
			g.Index, g.Name, vram, free, g.DriverVersion, g.Source)
	}
	if c.Model != nil {
		fmt.Fprintf(&b, "  Model        : %s (%s)", c.Model.File, c.Model.Quant)
		if c.Model.SHA256 != "" {
			fmt.Fprintf(&b, " sha256=%s…", c.Model.SHA256[:16])
		}
		fmt.Fprintf(&b, "\n")
	}
	if c.Params != nil {
		fmt.Fprintf(&b, "  Parametreler : ctx=%d kv=%s/%s ngl=%d group=%d/%d flash=%v\n",
			c.Params.Ctx, c.Params.KVK, c.Params.KVV, c.Params.NGPULayers,
			c.Params.Batch, c.Params.UBatch, c.Params.FlashAttn)
	}
	if c.Measured != nil {
		m := c.Measured
		fmt.Fprintf(&b, "  Yükleme      : %.2f s\n", m.LoadS)
		if m.PeakVRAMMiB != nil {
			fmt.Fprintf(&b, "  Tepe VRAM    : %.0f MiB", *m.PeakVRAMMiB)
			if m.PeakDeltaMiB != nil {
				fmt.Fprintf(&b, " (+%.0f MiB model üstü)", *m.PeakDeltaMiB)
			}
			fmt.Fprintf(&b, "\n")
		}
		if m.GenTokensPerSec != nil {
			fmt.Fprintf(&b, "  Üretim hızı  : %.2f tok/s\n", *m.GenTokensPerSec)
		}
		if m.PromptTokensSec != nil {
			fmt.Fprintf(&b, "  Prompt hızı  : %.2f tok/s\n", *m.PromptTokensSec)
		}
		if m.TTFTms != nil {
			fmt.Fprintf(&b, "  TTFT (kaba)  : %.0f ms\n", *m.TTFTms)
		}
		if m.ErrorMessage != "" {
			fmt.Fprintf(&b, "  Hata         : %s\n", m.ErrorMessage)
		}
	}
	for _, n := range c.Notes {
		fmt.Fprintf(&b, "  Not          : %s\n", n)
	}
	if len(c.Device.Warnings) > 0 {
		for _, w := range c.Device.Warnings {
			fmt.Fprintf(&b, "  Uyarı        : %s\n", w)
		}
	}
	return b.String()
}

func valOr0(p *float64) float64 {
	if p == nil {
		return 0
	}
	return *p
}
