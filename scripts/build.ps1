# Cross-compiles Eric's Castle for Windows, macOS and Linux into dist\, then writes dist\SHA256SUMS (the six programs'
# SHA-256, names only, sorted) and signs it with the release key (dist\SHA256SUMS.sig), which the app checks before it
# installs an update. The key is the file ERICSCASTLE_SIGN_KEY names, else ~\.config\ericscastle\release.ed25519
# (docs/RELEASE.md). Without it the build is for testing only: it can't be released.
# It makes no Linux packages (.deb, .rpm, Arch): those come from scripts/build.sh only (docs/RELEASE.md).
# Usage: powershell -ExecutionPolicy Bypass -File scripts\build.ps1 [version]
param([string]$Version = "dev")  # a release version is "1.0.1_2026.12.20" (scripts/release.sh picks it on the Pi)
$ErrorActionPreference = "Stop"
Set-Location (Join-Path $PSScriptRoot "..")
New-Item -ItemType Directory -Force -Path dist | Out-Null
Remove-Item -ErrorAction SilentlyContinue dist/SHA256SUMS, dist/SHA256SUMS.sig  # never a signature left over from another build
$env:CGO_ENABLED = "0"
$names = @()
foreach ($t in "windows/amd64","windows/arm64","darwin/arm64","darwin/amd64","linux/amd64","linux/arm64") {
  $os, $arch = $t.Split("/")
  $name = "ericscastle-$os-$arch"
  if ($os -eq "windows") { $name += ".exe" }
  Write-Host "building dist/$name"
  $env:GOOS = $os; $env:GOARCH = $arch
  go build -trimpath -ldflags "-s -w -X main.version=$Version" -o "dist/$name" ./cmd/ericscastle
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  $names += $name
}
Remove-Item Env:GOOS, Env:GOARCH

# "<sha256 hex>  <name>", lower case, as sha256sum writes it, in name order, with a plain newline and no byte order mark
$lines = foreach ($n in ($names | Sort-Object)) {
  "$((Get-FileHash -Algorithm SHA256 "dist/$n").Hash.ToLower())  $n"
}
[System.IO.File]::WriteAllText((Join-Path (Get-Location) "dist/SHA256SUMS"), (($lines -join "`n") + "`n"), (New-Object System.Text.UTF8Encoding $false))
Write-Host "wrote dist/SHA256SUMS"
$home_ = if ($env:USERPROFILE) { $env:USERPROFILE } else { $HOME }
$key = if ($env:ERICSCASTLE_SIGN_KEY) { $env:ERICSCASTLE_SIGN_KEY } else { Join-Path $home_ ".config/ericscastle/release.ed25519" }
if (Test-Path $key) {
  go run ./scripts/relsign dist/SHA256SUMS
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} else {
  Write-Warning "no release key ($key), so dist/SHA256SUMS.sig was not written. This build can't be released: the app refuses an update that isn't signed."
}
Write-Host "done: 6 programs and SHA256SUMS in dist/"
