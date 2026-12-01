//go:build windows

package main

import (
	"os"
	"path/filepath"
	"syscall"
	"unsafe"
)

var (
	modkernel32          = syscall.NewLazyDLL("kernel32.dll")
	procGetDiskFreeSpace = modkernel32.NewProc("GetDiskFreeSpaceExW")
)

// freeSpace — GetDiskFreeSpaceExW ile sürücünün boş baytı.
// Yol henüz yoksa (cache ilk çalıştırmada oluşmaz) sürücü köküne düşülür.
func freeSpace(path string) (int64, error) {
	p := path
	if st, err := os.Stat(p); err != nil || st.IsDir() == false {
		for {
			if st, err := os.Stat(p); err == nil && st.IsDir() {
				break
			}
			next := filepath.Dir(p)
			if next == p {
				return 0, os.ErrNotExist
			}
			p = next
		}
	}
	root := filepath.Clean(p)
	if vol := filepath.VolumeName(root); vol != "" {
		root = vol + `\`
	}
	var freeAvail, total, freeTotal int64
	r, _, err := procGetDiskFreeSpace.Call(
		uintptr(unsafe.Pointer(syscall.StringToUTF16Ptr(root))),
		uintptr(unsafe.Pointer(&freeAvail)),
		uintptr(unsafe.Pointer(&total)),
		uintptr(unsafe.Pointer(&freeTotal)))
	if r == 0 {
		return 0, err
	}
	return freeAvail, nil
}
