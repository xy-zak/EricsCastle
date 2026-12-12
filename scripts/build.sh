#!/usr/bin/env sh
# Cross-compiles Eric's Castle for Windows, macOS and Linux into dist/, then writes dist/SHA256SUMS (the six programs'
# SHA-256, names only, sorted) and signs it with the release key (dist/SHA256SUMS.sig), which the app checks before it
# installs an update. The key is the file ERICSCASTLE_SIGN_KEY names, else ~/.config/ericscastle/release.ed25519
# (docs/RELEASE.md). Without it the build is for testing only: it can't be released.
# Usage: scripts/build.sh [version]   (a release version is "1.0.1_2026.12.20"; scripts/release.sh picks it. Default: dev)
set -eu
cd "$(dirname "$0")/.."
VERSION="${1:-dev}"
mkdir -p dist
rm -f dist/SHA256SUMS dist/SHA256SUMS.sig  # never a signature left over from another build
names=""
for target in windows/amd64 windows/arm64 darwin/arm64 darwin/amd64 linux/amd64 linux/arm64; do
  os="${target%/*}"; arch="${target#*/}"
  name="ericscastle-$os-$arch"
  [ "$os" = windows ] && name="$name.exe"
  echo "building dist/$name"
  CGO_ENABLED=0 GOOS="$os" GOARCH="$arch" go build -trimpath -ldflags "-s -w -X main.version=$VERSION" -o "dist/$name" ./cmd/ericscastle
  names="$names $name"
done

# "<sha256>  <name>", as sha256sum writes it (shasum on a Mac), in name order, run inside dist/ so no folder is in the names
sorted=$(printf '%s\n' $names | LC_ALL=C sort)
if command -v sha256sum >/dev/null 2>&1; then
  (cd dist && sha256sum $sorted > SHA256SUMS)
else
  (cd dist && shasum -a 256 $sorted > SHA256SUMS)
fi
echo "wrote dist/SHA256SUMS"
key="${ERICSCASTLE_SIGN_KEY:-$HOME/.config/ericscastle/release.ed25519}"
if [ -f "$key" ]; then
  go run ./scripts/relsign dist/SHA256SUMS
else
  echo "WARNING: no release key ($key), so dist/SHA256SUMS.sig was not written." >&2
  echo "         This build can't be released: the app refuses an update that isn't signed." >&2
fi
echo "done: 6 programs and SHA256SUMS in dist/"
