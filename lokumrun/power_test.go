package main

import "testing"

func TestParseMemPower(t *testing.T) {
	cases := []struct {
		in      string
		wantMem *float64
		wantW   *float64
	}{
		{"3085, 74.62\n", f64(3085), f64(74.62)},
		{"2002, 0.00\n", f64(2002), f64(0)},
		{"1234, N/A\n", f64(1234), nil}, // sürücü güç okuyamıyor: alan yayınlanmaz
		{"1234\n", f64(1234), nil},      // tek kolon (eski biçim)
		{"", nil, nil},                  // boş çıktı: hiçbir şey iddia etme
		{"N/A, 10\n", nil, f64(10)},     // bozuk bellek, sağlam güç
	}
	for _, c := range cases {
		mem, w := parseMemPower(c.in)
		if (mem == nil) != (c.wantMem == nil) || (mem != nil && *mem != *c.wantMem) {
			t.Fatalf("%q bellek: istenen %v, alınan %v", c.in, c.wantMem, mem)
		}
		if (w == nil) != (c.wantW == nil) || (w != nil && *w != *c.wantW) {
			t.Fatalf("%q güç: istenen %v, alınan %v", c.in, c.wantW, w)
		}
	}
}

func TestSamplerPowerAggregation(t *testing.T) {
	// nvidia-smi'e bağımlı olmadan ortalama/tepe/boş-sampler davranışı.
	s := &vramSampler{stop: make(chan struct{})}
	s.sumW, s.peakW, s.nW = 100+200+150, 200, 3
	r := s.samplePower()
	if r.nW != 3 || r.peakW != 200 || r.avgW != 150 {
		t.Fatalf("beklenen 3/200/150, alınan %+v", r)
	}
	// pencere sıfırlanınca hiçbir şey iddia edilmemeli (n=0 -> yayınlanmaz)
	s.resetPower()
	if r2 := s.samplePower(); r2.nW != 0 || r2.avgW != 0 || r2.peakW != 0 {
		t.Fatalf("sıfırlanmış sampler n=0/avg=0/tepe=0 olmalı, alınan %+v", r2)
	}
}
