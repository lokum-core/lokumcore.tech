package main

// device.go — donanım algılama.
//
// Tasarım kuralı: hiçbir sayı uydurulmaz. Bir alan alınamıyorsa nil/boş kalır ve
// `Source` alanı nasıl alındığını söyler. Paneldeki üç rozet (TESPİT / ÇIKARIM /
// ÖLÇÜM) bu ayrımı taşır; bu araç yalnızca TESPİT ve ÖLÇÜM üretir.

import (
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"runtime"
	"strconv"
	"strings"
	"time"
)

type GPU struct {
	Index         int      `json:"index"`
	Name          string   `json:"name"`
	VRAMTotalMiB  *float64 `json:"vram_total_mib"`
	VRAMFreeMiB   *float64 `json:"vram_free_mib"`
	VRAMUsedMiB   *float64 `json:"vram_used_mib"`
	DriverVersion string   `json:"driver_version,omitempty"`
	DriverModel   string   `json:"driver_model,omitempty"` // WDDM / KMD
	ComputeCap    string   `json:"compute_capability,omitempty"`
	Backend       string   `json:"backend"`      // cuda / rocm / metal / vulkan / none
	Unified       bool     `json:"unified_memory"` // Apple Silicon, APU
	DisplayActive *bool    `json:"display_active"`
	Source        string   `json:"source"` // nvidia-smi / rocm-smi / system_profiler / wmi / none
}

type CPUInfo struct {
	Name     string `json:"name,omitempty"`
	Logical  int    `json:"logical_cores"`
	Physical int    `json:"physical_cores,omitempty"`
	Source   string `json:"source"`
}

type Memory struct {
	TotalMiB *float64 `json:"total_mib"`
	FreeMiB  *float64 `json:"free_mib"`
	Source   string   `json:"source"`
}

type Device struct {
	OS            string  `json:"os"`
	OSVersion     string  `json:"os_version,omitempty"`
	Arch          string  `json:"arch"`
	GPUs          []GPU   `json:"gpus"`
	CPU           CPUInfo `json:"cpu"`
	Memory        Memory  `json:"memory"`
	LlamaCPP      string  `json:"llamacpp_path,omitempty"`
	OllamaPresent bool    `json:"ollama_present"`
	ShellAdmin    bool    `json:"is_elevated"`
	DetectedAt    string  `json:"detected_at"`
	Warnings      []string `json:"warnings,omitempty"`
}

func f64(v float64) *float64 { return &v }

func runCtx(timeout time.Duration, name string, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	c := exec.CommandContext(ctx, name, args...)
	c.Env = os.Environ()
	out, err := c.Output()
	return string(out), err
}

func which(bin string) string {
	if p, err := exec.LookPath(bin); err == nil {
		return p
	}
	return ""
}

// ---------------------------------------------------------------- Windows

func detectWindows(d *Device) {
	// OS sürümü
	if out, err := runCtx(4*time.Second, "cmd", "/c", "ver"); err == nil {
		d.OSVersion = strings.TrimSpace(out)
	}
	// CPU adı + RAM: wmic Windows 11'de kaldırıldı, CIM kullan.
	psScript := `$cs = Get-CimInstance Win32_ComputerSystem
$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
$os = Get-CimInstance Win32_OperatingSystem
[pscustomobject]@{
  cpu=$cpu.Name
  cores=$cpu.NumberOfCores
  threads=$cpu.NumberOfLogicalProcessors
  totalKB=$cs.TotalPhysicalMemory/1KB
  freeKB=$os.FreePhysicalMemory
} | ConvertTo-Json -Compress`
	out, err := runCtx(20*time.Second, "powershell", "-NoProfile", "-NonInteractive", "-Command", psScript)
	if err != nil {
		// cmd.exe üzerinden dene (bazı kilitli ortamlarda powershell yolu farklı)
		out, err = runCtx(20*time.Second, "cmd", "/c", "powershell -NoProfile -NonInteractive -Command \""+
			strings.ReplaceAll(psScript, "\n", "; ")+"\"")
	}
	if err == nil {
		var v struct {
			CPU     string  `json:"cpu"`
			Cores   int     `json:"cores"`
			Threads int     `json:"threads"`
			TotalKB float64 `json:"totalKB"`
			FreeKB  float64 `json:"freeKB"`
		}
		if json.Unmarshal([]byte(strings.TrimSpace(out)), &v) == nil {
			if v.CPU != "" {
				d.CPU.Name = strings.TrimSpace(v.CPU)
				d.CPU.Source = "Win32_Processor"
			}
			if v.Cores > 0 {
				d.CPU.Physical = v.Cores
			}
			if v.Threads > 0 {
				d.CPU.Logical = v.Threads
			}
			if v.TotalKB > 0 {
				d.Memory.TotalMiB = f64(v.TotalKB / 1024)
				if v.FreeKB > 0 {
					d.Memory.FreeMiB = f64(v.FreeKB / 1024)
				}
				d.Memory.Source = "Win32_OperatingSystem"
			}
		} else {
			d.Warnings = append(d.Warnings, "CIM yanıtı ayrıştırılamadı")
		}
	} else {
		d.Warnings = append(d.Warnings, "CPU/RAM sorgusu başarısız (yönetici gerekmiyor, PowerShell yolu olmayabilir)")
	}
}

// nvidia-smi her üç işletim sisteminde de aynı CSV'yi verir.
func detectNvidia(d *Device) {
	if which("nvidia-smi") == "" {
		return
	}
	fields := "index,name,memory.total,memory.used,memory.free,driver_version,compute_cap"
	out, err := runCtx(8*time.Second, "nvidia-smi", "--query-gpu="+fields, "--format=csv,noheader,nounits")
	if err != nil {
		d.Warnings = append(d.Warnings, "nvidia-smi çalıştırılamadı: "+err.Error())
		return
	}
	existing := map[int]bool{}
	for _, g := range d.GPUs {
		existing[g.Index] = true
	}
	for _, ln := range strings.Split(strings.TrimSpace(out), "\n") {
		parts := strings.Split(ln, ",")
		if len(parts) < 6 {
			continue
		}
		idx, err := strconv.Atoi(strings.TrimSpace(parts[0]))
		if err != nil {
			continue
		}
		if existing[idx] {
			continue
		}
		g := GPU{
			Index:         idx,
			Name:          strings.TrimSpace(parts[1]),
			DriverVersion: strings.TrimSpace(parts[5]),
			Backend:       "cuda",
			Source:        "nvidia-smi",
		}
		if v, err := strconv.ParseFloat(strings.TrimSpace(parts[2]), 64); err == nil && v > 0 {
			g.VRAMTotalMiB = f64(v)
		}
		if v, err := strconv.ParseFloat(strings.TrimSpace(parts[3]), 64); err == nil {
			g.VRAMUsedMiB = f64(v)
		}
		if v, err := strconv.ParseFloat(strings.TrimSpace(parts[4]), 64); err == nil {
			g.VRAMFreeMiB = f64(v)
		}
		if len(parts) > 6 {
			g.ComputeCap = strings.TrimSpace(parts[6])
		}
		if runtime.GOOS == "windows" {
			// Ekran sürüp sürmediğini nvidia-smi doğrudan söylemez; VRAM kullanımından
			// kaba çıkarım yapılabilir ama uydurmuyoruz: bilinmiyor bırakıyoruz.
			g.DriverModel = "WDDM"
		}
		d.GPUs = append(d.GPUs, g)
	}
	if len(d.GPUs) > 0 {
		d.Warnings = append(d.Warnings,
			"WDDM rezervi ayrıca ölçülür; VRAM.total sürücünün bildirdiği toplamdır, kullanılabilir bellek daha az olabilir")
	}
}

// ---------------------------------------------------------------- Linux

func detectLinux(d *Device) {
	if b, err := os.ReadFile("/etc/os-release"); err == nil {
		for _, ln := range strings.Split(string(b), "\n") {
			if v, ok := strings.CutPrefix(strings.TrimSpace(ln), "PRETTY_NAME="); ok {
				d.OSVersion = strings.Trim(strings.TrimSpace(v), `"`)
			}
		}
	}
	if b, err := os.ReadFile("/proc/cpuinfo"); err == nil {
		for _, ln := range strings.Split(string(b), "\n") {
			if strings.HasPrefix(ln, "model name") {
				if _, v, ok := strings.Cut(ln, ":"); ok {
					d.CPU.Name = strings.TrimSpace(v)
					break
				}
			}
		}
	}
	if b, err := os.ReadFile("/proc/meminfo"); err == nil {
		var total, avail float64
		for _, ln := range strings.Split(string(b), "\n") {
			f := strings.Fields(ln)
			if len(f) < 2 {
				continue
			}
			v, _ := strconv.ParseFloat(f[1], 64) // kB
			switch f[0] {
			case "MemTotal:":
				total = v
			case "MemAvailable:":
				avail = v
			}
		}
		if total > 0 {
			d.Memory.TotalMiB = f64(total / 1024)
			d.Memory.FreeMiB = f64(avail / 1024)
			d.Memory.Source = "/proc/meminfo"
		}
	}
	// AMD
	if which("rocm-smi") != "" {
		out, err := runCtx(8*time.Second, "rocm-smi", "--showproductname", "--showmeminfo", "vram", "--csv")
		if err == nil && strings.TrimSpace(out) != "" {
			g := GPU{Index: len(d.GPUs), Backend: "rocm", Source: "rocm-smi", Name: "AMD GPU"}
			for _, ln := range strings.Split(out, "\n") {
				for _, tok := range strings.Split(ln, ",") {
					tok = strings.TrimSpace(tok)
					if v, err := strconv.ParseFloat(tok, 64); err == nil {
						// rocm-smi farklı sürümlere göre bayt ya da MiB verir; ikisini de dene
						if v > 1e6 {
							g.VRAMTotalMiB = f64(v / 1024 / 1024)
						} else if v > 256 {
							g.VRAMTotalMiB = f64(v)
						}
					}
				}
			}
			d.GPUs = append(d.GPUs, g)
		}
	}
}

// ---------------------------------------------------------------- macOS

func detectDarwin(d *Device) {
	if out, err := runCtx(10*time.Second, "sw_vers", "-productVersion"); err == nil {
		d.OSVersion = "macOS " + strings.TrimSpace(out)
	}
	out, err := runCtx(15*time.Second, "system_profiler", "SPHardwareDataType", "SPDisplaysDataType")
	if err != nil {
		d.Warnings = append(d.Warnings, "system_profiler çalıştırılamadı")
		return
	}
	var chip string
	for _, ln := range strings.Split(out, "\n") {
		t := strings.TrimSpace(ln)
		if v, ok := strings.CutPrefix(t, "Chip:"); ok {
			chip = strings.TrimSpace(v)
		}
		if v, ok := strings.CutPrefix(t, "Total Number of Cores:"); ok {
			if n, err := strconv.Atoi(strings.TrimSpace(strings.Split(v, "(")[0])); err == nil {
				d.CPU.Logical = n
			}
		}
	}
	if chip != "" {
		d.CPU.Name = chip
		d.CPU.Source = "system_profiler"
		// Apple Silicon birleşik bellek kullanır: VRAM = sistem belleği
		g := GPU{
			Index: 0, Name: chip, Backend: "metal", Unified: true,
			Source: "system_profiler",
		}
		if out2, err := runCtx(8*time.Second, "sysctl", "-n", "hw.memsize"); err == nil {
			if v, err := strconv.ParseFloat(strings.TrimSpace(out2), 64); err == nil {
				g.VRAMTotalMiB = f64(v / 1024 / 1024)
			}
		}
		d.GPUs = append(d.GPUs, g)
	}
}

// ---------------------------------------------------------------- ortak

func detectLlamaCPP(d *Device) {
	// Ölçümün hangi ikiliyle yapılacağı burada da aynı sırayla: panelin kendi
	// indirdiği CUDA derlemesi önce gelir (kullanıcının PATH'indeki sürüm sıklıkla
	// CPU-only'dır ve sayıları düşürür), sistem kurulumu sonra gelir. Path ekranda
	// göründüğü için hangi ikilinin kullanıldığı gizli kalmaz.
	cands := []string{}
	if p := cacheLlama("llama-cuda"); p != "" {
		cands = append(cands, p)
	}
	for _, n := range []string{"llama-server", "llama-cli", "llama-bench"} {
		if p := which(n); p != "" {
			cands = append(cands, p)
		}
	}
	if p := cacheLlama("llama-cpu"); p != "" {
		cands = append(cands, p)
	}
	if len(cands) > 0 {
		d.LlamaCPP = cands[0]
	}
}

func Detect() Device {
	d := Device{
		OS:         runtime.GOOS,
		Arch:       runtime.GOARCH,
		DetectedAt: time.Now().UTC().Format(time.RFC3339),
		CPU:        CPUInfo{Logical: runtime.NumCPU(), Source: "runtime"},
		GPUs:       []GPU{},
	}
	switch runtime.GOOS {
	case "windows":
		detectWindows(&d)
	case "linux":
		detectLinux(&d)
	case "darwin":
		detectDarwin(&d)
	}
	detectNvidia(&d)
	detectLlamaCPP(&d)
	if which("ollama") != "" {
		d.OllamaPresent = true
	}
	if len(d.GPUs) == 0 {
		d.Warnings = append(d.Warnings, "GPU algılanmadı; CPU-only profil kullanılacak")
	}
	return d
}

func (d Device) JSON() string {
	b, _ := json.MarshalIndent(d, "", "  ")
	return string(b)
}
