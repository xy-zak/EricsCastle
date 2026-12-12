#!/usr/bin/env sh
# Makes a release of Eric's Castle (docs/RELEASE.md): picks the next version, builds and signs the six programs and the six
# Linux packages, smoke-tests this computer's program, tags the commit and creates the GitHub release with the 15 files
# (6 programs, 6 packages, SHA256SUMS, SHA256SUMS.sig and THIRD_PARTY_LICENSES.txt), as a draft unless --publish.
#
# Usage: scripts/release.sh [patch|minor|major|X.Y.Z] [--notes FILE] [--publish] [--dry-run]
#   patch           the default: 1.0.0 → 1.0.1 (fixes)
#   minor           1.0.1 → 1.1.0 (something new)
#   major           1.1.0 → 2.0.0 (a big change)
#   X.Y.Z           exactly this number (it must be newer than the last release's)
#   --notes FILE    the release notes (Markdown); without it GitHub writes them from the pull requests since the last one.
#                   Either way scripts/downloads.sh's table of which file is for which computer comes first
#   --publish       publish at once (else it stays a draft to read over: gh release edit <tag> --draft=false --latest)
#   --dry-run       say which version it would be, and stop
#
# The version is the number and the day it is built: "1.0.1_2026.12.20", tagged "v1.0.1_2026.12.20". The number goes up
# from the newest tag of that form (none yet: 1.0.0). It runs on main, clean and the same as origin/main, and needs the
# release key (scripts/build.sh says where), Go, curl and gh.
set -eu
cd "$(dirname "$0")/.."

bump=patch notes="" publish=0 dry=0
while [ $# -gt 0 ]; do
  case "$1" in
    patch|minor|major) bump=$1 ;;
    [0-9]*.[0-9]*.[0-9]*) bump=$1 ;;
    --notes) [ $# -ge 2 ] || { echo "release: --notes needs a file" >&2; exit 2; }; notes=$2; shift ;;
    --publish) publish=1 ;;
    --dry-run) dry=1 ;;
    -h|--help) sed -n '2,18p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "release: what is \"$1\"? (scripts/release.sh --help)" >&2; exit 2 ;;
  esac
  shift
done
[ -z "$notes" ] || [ -f "$notes" ] || { echo "release: no notes file $notes" >&2; exit 2; }

git fetch -q origin --tags
# the newest numbered release: tags v<X.Y.Z>_<date>, by their number
last=$(git tag -l 'v[0-9]*.[0-9]*.[0-9]*_*' | sed 's/^v//; s/_.*//' | grep -E '^[0-9]+\.[0-9]+\.[0-9]+$' | sort -t. -k1,1n -k2,2n -k3,3n | tail -n 1)
newer() { # is $1 a newer X.Y.Z than $2?
  [ "$1" != "$2" ] && [ "$(printf '%s\n%s\n' "$1" "$2" | sort -t. -k1,1n -k2,2n -k3,3n | tail -n 1)" = "$1" ]
}
if [ -z "$last" ]; then
  case "$bump" in patch|minor|major) next=1.0.0 ;; *) next=$bump ;; esac
else
  IFS=. read -r ma mi pa <<EOF
$last
EOF
  case "$bump" in
    patch) next="$ma.$mi.$((pa + 1))" ;;
    minor) next="$ma.$((mi + 1)).0" ;;
    major) next="$((ma + 1)).0.0" ;;
    *) newer "$bump" "$last" || { echo "release: $bump isn't newer than the last release, $last" >&2; exit 1; }; next=$bump ;;
  esac
fi
echo "$next" | grep -Eq '^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}$' || { echo "release: $next isn't a version number" >&2; exit 1; }
version="${next}_$(date +%Y.%m.%d)"
tag="v$version"
echo "release: last ${last:-none}, this one $version (tag $tag)"
[ "$dry" = 0 ] || exit 0

git rev-parse -q --verify "refs/tags/$tag" >/dev/null && { echo "release: the tag $tag exists already" >&2; exit 1; }
[ "$(git rev-parse --abbrev-ref HEAD)" = main ] || { echo "release: not on main" >&2; exit 1; }
[ -z "$(git status --porcelain --untracked-files=no)" ] || { echo "release: there are uncommitted changes" >&2; exit 1; }
[ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] || { echo "release: main isn't the same as origin/main (pull or push first)" >&2; exit 1; }

rm -rf dist
scripts/build.sh "$version"
[ -f dist/SHA256SUMS.sig ] || { echo "release: no signature, so it can't be released (see the warning above)" >&2; exit 1; }
# the six packages build.sh made, each for amd64 and arm64: a release without one isn't uploaded
for pkg in "ericscastle_${next}-1_amd64.deb" "ericscastle_${next}-1_arm64.deb" \
  "ericscastle-${next}-1.x86_64.rpm" "ericscastle-${next}-1.aarch64.rpm" \
  "ericscastle-${next}-1-x86_64.pkg.tar.zst" "ericscastle-${next}-1-aarch64.pkg.tar.zst"; do
  [ -f "dist/$pkg" ] || { echo "release: dist/$pkg is missing" >&2; exit 1; }
done
scripts/smoke.sh "" "$version"

git tag -a "$tag" -m "Eric's Castle $version"
git push -q origin "$tag"
# the notes: the download table (scripts/downloads.sh), then your notes or GitHub's, made from the pull requests
body=$(mktemp)
trap 'rm -f "$body"' EXIT
{
  scripts/downloads.sh "$tag"
  printf '\n---\n\n'
  if [ -n "$notes" ]; then cat "$notes"; else gh api -X POST "repos/{owner}/{repo}/releases/generate-notes" -f tag_name="$tag" --jq .body; fi
} > "$body"
set -- --notes-file "$body"
gh release create "$tag" dist/ericscastle-windows-* dist/ericscastle-darwin-* dist/ericscastle-linux-* \
  dist/*.deb dist/*.rpm dist/*.pkg.tar.zst dist/SHA256SUMS dist/SHA256SUMS.sig THIRD_PARTY_LICENSES.txt \
  --draft --title "Eric's Castle $next" "$@"
if [ "$publish" = 1 ]; then
  gh release edit "$tag" --draft=false --latest >/dev/null
  echo "release: published $tag"
else
  echo "release: $tag is a draft. Read it over on GitHub, then publish it: gh release edit $tag --draft=false --latest"
fi
