package update

import (
	"crypto/ed25519"
	"encoding/base64"
	"encoding/hex"
	"strings"
)

// PublicKey is the release key's public half: base64 of the 32-byte Ed25519 key. Its private half signs SHA256SUMS
// (scripts/relsign); an update the key didn't sign is refused.
const PublicKey = "+90wNYyWViWxnh6dIFNYr1toq/N2OXPBh8T4wV1153s="

// ParseKey reads a base64 Ed25519 public key.
func ParseKey(s string) (ed25519.PublicKey, error) {
	b, err := base64.StdEncoding.DecodeString(strings.TrimSpace(s))
	if err != nil || len(b) != ed25519.PublicKeySize {
		return nil, errBadKey.With()
	}
	return ed25519.PublicKey(b), nil
}

// verifySig checks that sig, the base64 of an Ed25519 signature, is key's signature of sums.
func verifySig(key ed25519.PublicKey, sums, sig []byte) error {
	raw, err := base64.StdEncoding.DecodeString(strings.TrimSpace(string(sig)))
	if err != nil || len(raw) != ed25519.SignatureSize || len(key) != ed25519.PublicKeySize {
		return errBadSignature.With()
	}
	if !ed25519.Verify(key, sums, raw) {
		return errBadSignature.With()
	}
	return nil
}

// sumFor finds name's SHA-256 in a SHA256SUMS file: one "<hex>  <name>" line per file, as sha256sum writes it
// (a "*" before the name marks binary mode and is tolerated). The hash is returned as raw bytes.
func sumFor(sums []byte, name string) ([]byte, bool) {
	for _, line := range strings.Split(string(sums), "\n") {
		line = strings.TrimRight(line, "\r")
		hexSum, file, ok := strings.Cut(line, " ")
		if !ok || len(hexSum) != 64 {
			continue
		}
		file = strings.TrimPrefix(strings.TrimPrefix(file, " "), "*")
		if file != name {
			continue
		}
		raw, err := hex.DecodeString(hexSum)
		if err != nil {
			return nil, false
		}
		return raw, true
	}
	return nil, false
}
