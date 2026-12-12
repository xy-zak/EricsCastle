#!/usr/bin/env sh
# Prints the "Which file do I need?" table that heads every release's notes (docs/RELEASE.md), with a direct link to
# each download, so nobody has to pick among the release's 15 files (17 with GitHub's source archives) by name.
# scripts/release.sh puts it above the notes; run it by hand to fix an older release's notes.
# Usage: scripts/downloads.sh <tag>   e.g. scripts/downloads.sh v1.0.1_2026.12.12
set -eu
tag="${1:?usage: scripts/downloads.sh <tag>}"
num="${tag#v}"; num="${num%%_*}"  # v1.0.1_2026.12.12 → 1.0.1
base="https://github.com/xy-zak/EricsCastle/releases/download/$tag"
link() { printf '[`%s`](%s/%s)' "$1" "$base" "$1"; }

cat <<EOF
## Which file do I need?

| Your computer | Download |
|---|---|
| Windows | $(link ericscastle-windows-amd64.exe) |
| Windows on ARM (Snapdragon laptops) | $(link ericscastle-windows-arm64.exe) |
| Mac with Apple silicon (M1 and later) | $(link ericscastle-darwin-arm64) |
| Mac with Intel | $(link ericscastle-darwin-amd64) |
| Ubuntu, Debian, Mint | $(link "ericscastle_${num}-1_amd64.deb") |
| Fedora | $(link "ericscastle-${num}-1.x86_64.rpm") |
| Arch, Omarchy, Manjaro | $(link "ericscastle-${num}-1-x86_64.pkg.tar.zst") |
| Any other Linux | $(link ericscastle-linux-amd64) |
| Raspberry Pi and other ARM Linux | $(link "ericscastle_${num}-1_arm64.deb") (Raspberry Pi OS, Debian), $(link "ericscastle-${num}-1.aarch64.rpm") (Fedora), $(link "ericscastle-${num}-1-aarch64.pkg.tar.zst") (Arch), or $(link ericscastle-linux-arm64) (any) |

**Not sure which Mac?** Apple menu → *About This Mac*: "Chip: Apple M…" is Apple silicon, "Processor: Intel" is Intel.

**How to start it**, and the install commands for the Linux packages: [Getting started](https://github.com/xy-zak/EricsCastle#getting-started).

**Already have Eric's Castle?** The plain programs update themselves from *Settings → Updates*. A Linux package updates by installing the new package the same way as the first.

The other files are for checking and building: \`SHA256SUMS\` and its signature, the licences, and the source code. You don't need them to use the app.
EOF
