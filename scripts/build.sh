#!/usr/bin/env sh
# Cross-compiles Eric's Castle for Windows, macOS and Linux into dist/. For a release version it also makes the Linux
# packages (.deb, .rpm and Arch .pkg.tar.zst, each for amd64 and arm64) with nfpm, from packaging/linux/. Then it writes
# dist/SHA256SUMS (the SHA-256 of the six programs and the six packages, names only, sorted) and signs it with the
# release key (dist/SHA256SUMS.sig), which the app checks before it installs an update. The key is the file
# ERICSCASTLE_SIGN_KEY names, else ~/.config/ericscastle/release.ed25519 (docs/RELEASE.md). Without it the build is for
# testing only: it can't be released.
# Usage: scripts/build.sh [version]   (a release version is "1.0.1_2026.12.20"; scripts/release.sh picks it. Default: dev)
set -eu
cd "$(dirname "$0")/.."
VERSION="${1:-dev}"
# The nfpm that makes the packages. It is built into a temporary folder, so nothing is installed and go.mod doesn't
# change. One place to change it; pick a release at least two weeks old.
NFPM_VERSION=v2.49.0
mkdir -p dist
# never a signature, a sum or a package left over from another build
rm -f dist/SHA256SUMS dist/SHA256SUMS.sig dist/*.deb dist/*.rpm dist/*.pkg.tar.zst
names=""
for target in windows/amd64 windows/arm64 darwin/arm64 darwin/amd64 linux/amd64 linux/arm64; do
  os="${target%/*}"; arch="${target#*/}"
  name="ericscastle-$os-$arch"
  [ "$os" = windows ] && name="$name.exe"
  echo "building dist/$name"
  CGO_ENABLED=0 GOOS="$os" GOARCH="$arch" go build -trimpath -ldflags "-s -w -X main.version=$VERSION" -o "dist/$name" ./cmd/ericscastle
  names="$names $name"
done

# The Linux packages: the program inside is built again with -X main.packaged=yes (its data goes to ~/.local/share and an
# update comes as a new package), in a temporary folder so it can't be taken for one of the six plain files. The package's
# version is the number alone ("1.0.1"); the program inside keeps the whole version.
pkgs=""
if printf '%s\n' "$VERSION" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+_'; then
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT INT TERM
  echo "building nfpm $NFPM_VERSION"
  GOBIN="$tmp" go install "github.com/goreleaser/nfpm/v2/cmd/nfpm@$NFPM_VERSION"
  for arch in amd64 arm64; do
    echo "building the packaged linux/$arch program"
    CGO_ENABLED=0 GOOS=linux GOARCH="$arch" go build -trimpath -ldflags "-s -w -X main.version=$VERSION -X main.packaged=yes" -o "$tmp/ericscastle-$arch" ./cmd/ericscastle
    for format in deb rpm archlinux; do
      echo "packaging $format for $arch"
      PKG_VERSION="${VERSION%%_*}" PKG_ARCH="$arch" PKG_PROGRAM="$tmp/ericscastle-$arch" \
        "$tmp/nfpm" package --config packaging/linux/nfpm.yaml --packager "$format" --target dist/ >/dev/null
    done
  done
  pkgs=$(cd dist && ls -1 *.deb *.rpm *.pkg.tar.zst 2>/dev/null || true)
  [ "$(printf '%s\n' "$pkgs" | wc -l)" -eq 6 ] || { echo "build: expected 6 packages in dist/, got:" >&2; printf '%s\n' "$pkgs" >&2; exit 1; }
else
  echo "no packages: \"$VERSION\" isn't a release version such as 1.0.1_2026.12.20"
fi

# "<sha256>  <name>", as sha256sum writes it (shasum on a Mac), in name order, run inside dist/ so no folder is in the names
sorted=$(printf '%s\n' $names $pkgs | LC_ALL=C sort)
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
if [ -n "$pkgs" ]; then
  echo "done: 6 programs, 6 packages and SHA256SUMS in dist/"
else
  echo "done: 6 programs and SHA256SUMS in dist/"
fi
