package main

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func writeKey(t *testing.T, dir string, newline string) (string, ed25519.PublicKey) {
	t.Helper()
	pub, priv, _ := ed25519.GenerateKey(rand.Reader)
	p := filepath.Join(dir, "release.ed25519")
	if err := os.WriteFile(p, []byte(base64.StdEncoding.EncodeToString(priv.Seed())+newline), 0o600); err != nil {
		t.Fatal(err)
	}
	return p, pub
}

func TestSign(t *testing.T) {
	dir := t.TempDir()
	keyFile, pub := writeKey(t, dir, "\n")
	file := filepath.Join(dir, "SHA256SUMS")
	os.WriteFile(file, []byte("abc  file\n"), 0o644)
	if err := sign(file, keyFile, pub); err != nil {
		t.Fatal(err)
	}
	b, _ := os.ReadFile(file + ".sig")
	raw, err := base64.StdEncoding.DecodeString(strings.TrimSpace(string(b)))
	if err != nil || !ed25519.Verify(pub, []byte("abc  file\n"), raw) {
		t.Fatalf("signature %q doesn't verify: %v", b, err)
	}
}

func TestSignRefuses(t *testing.T) {
	dir := t.TempDir()
	keyFile, _ := writeKey(t, dir, "")
	other, _, _ := ed25519.GenerateKey(rand.Reader)
	file := filepath.Join(dir, "SHA256SUMS")
	os.WriteFile(file, []byte("x"), 0o644)
	for name, c := range map[string]struct {
		file, key string
		want      ed25519.PublicKey
	}{
		"another key": {file, keyFile, other},
		"no key file": {file, filepath.Join(dir, "none"), nil},
		"no file":     {filepath.Join(dir, "none"), keyFile, nil},
		"not a seed":  {file, file, nil},
	} {
		if err := sign(c.file, c.key, c.want); err == nil {
			t.Errorf("%s: signed", name)
		}
	}
	if _, err := os.Stat(file + ".sig"); !os.IsNotExist(err) {
		t.Error("a refused signing left a .sig")
	}
}

func TestKeyPathPrefersTheEnvironment(t *testing.T) {
	t.Setenv("ERICSCASTLE_SIGN_KEY", "/somewhere/key")
	if p, err := keyPath(); err != nil || p != "/somewhere/key" {
		t.Errorf("keyPath = %q, %v", p, err)
	}
	t.Setenv("ERICSCASTLE_SIGN_KEY", "")
	t.Setenv("HOME", "/home/someone")
	if p, _ := keyPath(); p != "/home/someone/.config/ericscastle/release.ed25519" {
		t.Errorf("keyPath = %q", p)
	}
}
