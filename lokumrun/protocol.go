package main

// protocol.go — `lokumrun://` protokol kaydı.
//
// Kural: kayıt OPSİYONEL ve geri alınabilir. Başarısız olursa sessizce Yol B'ye
// (dosya bırakma) düşer ve kullanıcıya hata gösterilmez.
//   Windows: HKCU\Software\Classes  (yönetici GEREKMEZ)
//   Linux  : ~/.local/share/applications + xdg-mime
//   macOS  : yalnız .app paketinde Info.plist gerekir → CLI'da desteklenmez
//
// Bu dosya "servis kurmaz" sözünü çiğnemez: tek bir HKCU anahtarı yazar, kaldırma
// komutu aynı yerde. Registry'de başka hiçbir şeye dokunmaz.

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
)

const protoScheme = "lokumrun"

func exePath() string {
	p, err := os.Executable()
	if err != nil {
		return ""
	}
	abs, err := filepath.Abs(p)
	if err != nil {
		return p
	}
	return abs
}

// RegisterProtocol — başarılıysa nil. Hata kullanıcıya gösterilmez, çağıran karar verir.
func RegisterProtocol() error {
	exe := exePath()
	if exe == "" {
		return fmt.Errorf("çalıştırılabilir yol bulunamadı")
	}
	switch runtime.GOOS {
	case "windows":
		base := `HKCU\Software\Classes\` + protoScheme
		cmds := [][]string{
			{"reg", "add", base, "/ve", "/d", "URL:Lokum Core verify", "/f"},
			{"reg", "add", base, "/v", "URL Protocol", "/d", "", "/f"},
			{"reg", "add", base + `\shell\open\command`, "/ve", "/d", `"` + exe + `" verify "%1"`, "/f"},
		}
		for _, c := range cmds {
			out, err := exec.Command(c[0], c[1:]...).CombinedOutput()
			if err != nil {
				return fmt.Errorf("reg başarısız: %v: %s", err, strings.TrimSpace(string(out)))
			}
		}
		return nil
	case "linux":
		home, err := os.UserHomeDir()
		if err != nil {
			return err
		}
		dir := filepath.Join(home, ".local", "share", "applications")
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return err
		}
		desktop := fmt.Sprintf(`[Desktop Entry]
Type=Application
Name=Lokum Core Verify
Exec=%s verify %%u
MimeType=x-scheme-handler/%s;
NoDisplay=true
Terminal=true
`, exe, protoScheme)
		p := filepath.Join(dir, "lokumrun.desktop")
		if err := os.WriteFile(p, []byte(desktop), 0o644); err != nil {
			return err
		}
		_ = exec.Command("update-desktop-database", dir).Run()
		if _, err := exec.LookPath("xdg-mime"); err == nil {
			_ = exec.Command("xdg-mime", "default", "lokumrun.desktop",
				"x-scheme-handler/"+protoScheme).Run()
		}
		return nil
	case "darwin":
		return fmt.Errorf("macOS: protokol kaydı .app paketi gerektirir; dosya sürükleme kullanın")
	}
	return fmt.Errorf("desteklenmeyen platform: %s", runtime.GOOS)
}

// UnregisterProtocol — kaldırma. Söz: geri alınabilir.
func UnregisterProtocol() error {
	switch runtime.GOOS {
	case "windows":
		out, err := exec.Command("reg", "delete",
			`HKCU\Software\Classes\`+protoScheme, "/f").CombinedOutput()
		if err != nil {
			return fmt.Errorf("reg delete: %v: %s", err, strings.TrimSpace(string(out)))
		}
		return nil
	case "linux":
		home, err := os.UserHomeDir()
		if err != nil {
			return err
		}
		p := filepath.Join(home, ".local", "share", "applications", "lokumrun.desktop")
		if err := os.Remove(p); err != nil && !os.IsNotExist(err) {
			return err
		}
		return nil
	}
	return nil
}

// ProtocolRegistered — kayıt var mı?
func ProtocolRegistered() bool {
	switch runtime.GOOS {
	case "windows":
		out, err := exec.Command("reg", "query",
			`HKCU\Software\Classes\`+protoScheme, "/ve").CombinedOutput()
		return err == nil && strings.Contains(string(out), "URL:")
	case "linux":
		home, err := os.UserHomeDir()
		if err != nil {
			return false
		}
		_, err = os.Stat(filepath.Join(home, ".local", "share", "applications", "lokumrun.desktop"))
		return err == nil
	}
	return false
}
