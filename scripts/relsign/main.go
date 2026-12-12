// Command relsign signs a release file (SHA256SUMS) with the release key, so the app will install the update
// (docs/UPDATES.md, docs/RELEASE.md):
//
//	go run ./scripts/relsign dist/SHA256SUMS      # writes dist/SHA256SUMS.sig
//
// The key is a file holding the base64 of the Ed25519 key's 32-byte seed (a trailing newline is fine), found at the
// path in ERICSCASTLE_SIGN_KEY, else ~/.config/ericscastle/release.ed25519. It is never printed. The signature is the
// base64 of the Ed25519 signature of the file's bytes, which is what the app checks against the public key compiled
// into it (internal/update). A key that isn't that one is refused: a release signed with it would be refused by every
// copy of the app.
//
// A new key pair: ed25519.GenerateKey in Go; the file holds base64 of priv.Seed(), and base64 of the public half goes
// in internal/update.PublicKey (every copy of the app already out has the old one).
package main

import (
	"crypto/ed25519"
	"encoding/base64"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"ericscastle/internal/update"
)

func main() {
	if len(os.Args) != 2 || strings.HasPrefix(os.Args[1], "-") {
		fmt.Fprintln(os.Stderr, "usage: go run ./scripts/relsign <file>   (writes <file>.sig)")
		os.Exit(2)
	}
	want, err := update.ParseKey(update.PublicKey)
	if err != nil {
		fmt.Fprintln(os.Stderr, "relsign:", err)
		os.Exit(1)
	}
	keyFile, err := keyPath()
	if err == nil {
		err = sign(os.Args[1], keyFile, want)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "relsign:", err)
		os.Exit(1)
	}
	fmt.Printf("signed %s -> %s.sig\n", os.Args[1], os.Args[1])
}

// keyPath is where the release key is: ERICSCASTLE_SIGN_KEY, else the file in the home folder's .config.
func keyPath() (string, error) {
	if p := os.Getenv("ERICSCASTLE_SIGN_KEY"); p != "" {
		return p, nil
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "", errors.New("no release key: set ERICSCASTLE_SIGN_KEY to its file")
	}
	return filepath.Join(home, ".config", "ericscastle", "release.ed25519"), nil
}

// sign writes file+".sig": the signature of file by the key in keyFile, which must be the key whose public half is want
// (nil: any).
func sign(file, keyFile string, want ed25519.PublicKey) error {
	raw, err := os.ReadFile(keyFile)
	if err != nil {
		return fmt.Errorf("no release key at %s (set ERICSCASTLE_SIGN_KEY to its file)", keyFile)
	}
	seed, err := base64.StdEncoding.DecodeString(strings.TrimSpace(string(raw)))
	if err != nil || len(seed) != ed25519.SeedSize {
		return fmt.Errorf("%s isn't the base64 of a 32-byte seed", keyFile)
	}
	key := ed25519.NewKeyFromSeed(seed)
	if want != nil && !key.Public().(ed25519.PublicKey).Equal(want) {
		return fmt.Errorf("%s isn't the release key: its public half isn't the one compiled into the app", keyFile)
	}
	data, err := os.ReadFile(file)
	if err != nil {
		return err
	}
	sig := base64.StdEncoding.EncodeToString(ed25519.Sign(key, data)) + "\n"
	return os.WriteFile(file+".sig", []byte(sig), 0o644)
}
