package engine

// The pinned Stockfish release. Each asset's SHA-256 is the release API's
// "digest" for it (https://api.github.com/repos/official-stockfish/Stockfish/releases/tags/sf_19),
// checked when pinned on 2026-12-03.
const (
	versionNumber = "19"
	Version       = "Stockfish " + versionNumber
	Release       = "sf_" + versionNumber
	// DownloadBase is where the release's assets are fetched from.
	DownloadBase = "https://github.com/official-stockfish/Stockfish/releases/download/" + Release + "/"
	// Licence and source, shown in Settings: Stockfish is GPL-3 and isn't shipped with the app.
	LicenceURL = "https://github.com/official-stockfish/Stockfish/blob/" + Release + "/Copying.txt"
	SourceURL  = "https://github.com/official-stockfish/Stockfish/tree/" + Release
)

// Asset is one download of the release.
type Asset struct {
	Name   string `json:"name"`   // file name in the release, e.g. stockfish-linux-arm64-universal.tar.gz
	SHA256 string `json:"sha256"` // hex
	Size   int64  `json:"size"`   // bytes
}

var manifest = map[string]Asset{
	"windows/amd64": {"stockfish-windows-x86-64-universal.zip", "3c8bf1f9ea66a09350a40df4f632288285ac206d99f33ab5842c408fc30b48a7", 81431614},
	"windows/arm64": {"stockfish-windows-arm64-universal.zip", "8372ad3f0d7276deb2c70f801f541ec7db463219fc6d9c7592864e542aa4f401", 80190536},
	"darwin/arm64":  {"stockfish-macos-universal.tar.gz", "a1f0e3bcc5a6927a11fe6fc8e54a779754645f3c2bae2cf13420fd1957adaa77", 82323876},
	"darwin/amd64":  {"stockfish-macos-universal.tar.gz", "a1f0e3bcc5a6927a11fe6fc8e54a779754645f3c2bae2cf13420fd1957adaa77", 82323876},
	"linux/amd64":   {"stockfish-linux-x86-64-universal.tar.gz", "9defc0d4e55d49c65a6d042f3e571a39fcea499ade6dbe741b53b8c65e03611f", 81388977},
	"linux/arm64":   {"stockfish-linux-arm64-universal.tar.gz", "fe26cfd1d9db4c8af3d21e24d9ff34cacb31c1f940085a7583da11796f2bac01", 80181250},
}

// AssetFor is the download for an OS and architecture (runtime.GOOS,
// runtime.GOARCH), if the release has one.
func AssetFor(goos, goarch string) (Asset, bool) {
	a, ok := manifest[goos+"/"+goarch]
	return a, ok
}
