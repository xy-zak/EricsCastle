#!/usr/bin/env sh
# Smoke-tests one built binary: starts it on a spare port with an empty data folder, checks it serves the app, imports,
# lists and deletes a game, refuses a foreign host, and stops cleanly. Needs only curl. Nothing touches your own data.
# Usage: scripts/smoke.sh [binary] [version]
#   binary   default: this computer's file in dist/ (run scripts/build.sh first)
#   version  if given, /api/info must report it
set -eu
cd "$(dirname "$0")/.."

os=$(uname -s | tr '[:upper:]' '[:lower:]'); arch=$(uname -m)
case "$arch" in x86_64|amd64) arch=amd64 ;; aarch64|arm64) arch=arm64 ;; esac
BIN="${1:-dist/ericscastle-$os-$arch}"
WANT="${2:-}"
[ -x "$BIN" ] || { echo "smoke: no runnable $BIN (build it with scripts/build.sh)"; exit 1; }

TMP=$(mktemp -d)
PORT=$((20000 + $$ % 20000))
BASE="http://127.0.0.1:$PORT"
PID=""
cleanup() { if [ -n "$PID" ]; then kill "$PID" 2>/dev/null; wait "$PID" 2>/dev/null; fi; rm -rf "$TMP"; }
trap cleanup EXIT INT TERM

pass=0
ok()   { pass=$((pass + 1)); echo "  ok    $1"; }
fail() { echo "  FAIL  $1"; [ -f "$TMP/out.log" ] && sed 's/^/        | /' "$TMP/out.log"; exit 1; }

echo "smoke: $BIN on port $PORT, data in $TMP/data"
"$BIN" --no-browser --port "$PORT" --data "$TMP/data" >"$TMP/out.log" 2>&1 &
PID=$!

# 1. it starts and answers within 15 s
i=0
until curl -fs -o /dev/null "$BASE/api/info"; do
  i=$((i + 1)); [ $i -gt 30 ] && fail "it didn't answer within 15 s"
  kill -0 "$PID" 2>/dev/null || fail "it exited at start"
  sleep 0.5
done
ok "starts and answers"
grep -q "ERIC'S CASTLE" "$TMP/out.log" && ok "prints its banner" || fail "no banner in the console"

# 2. the app and its files
curl -fs "$BASE/" | grep -q "<title>Eric's Castle</title>" && ok "serves the page" || fail "GET / isn't the app"
for f in app.js tokens.css fonts/AlloVariable.woff2 vendor/chess.js; do
  curl -fs -o /dev/null "$BASE/static/$f" || fail "GET /static/$f"
done
ok "serves its static files"
INFO=$(curl -fs "$BASE/api/info")
if [ -n "$WANT" ]; then
  echo "$INFO" | grep -q "\"version\":\"$WANT\"" && ok "reports version $WANT" || fail "version isn't $WANT: $INFO"
fi

# 3. a game in, listed, opened, deleted
PGN='[Event \"Smoke\"]\n[White \"Smoke White\"]\n[Black \"Smoke Black\"]\n[Result \"1-0\"]\n\n1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0\n'
curl -fs -X POST -H 'Content-Type: application/json' -d "{\"pgn\": \"$PGN\"}" "$BASE/api/games/import" >"$TMP/import.json" \
  || fail "import refused: $(cat "$TMP/import.json" 2>/dev/null)"
ID=$(sed -n 's/.*"added":\["\([^"]*\)"\].*/\1/p' "$TMP/import.json")
[ -n "$ID" ] && ok "imports a game ($ID)" || fail "import didn't add one: $(cat "$TMP/import.json")"
curl -fs "$BASE/api/library" | grep -q "\"$ID\"" && ok "lists it" || fail "the library hasn't got $ID after the import"
curl -fs "$BASE/api/games/$ID" | grep -q 'Smoke White' && ok "opens it" || fail "GET /api/games/$ID"
[ -f "$TMP/data/games/$ID.pgn" ] && ok "keeps it as games/$ID.pgn" || fail "no games/$ID.pgn in the data folder"
curl -fs -o /dev/null -X DELETE "$BASE/api/games/$ID" && [ ! -f "$TMP/data/games/$ID.pgn" ] && ls "$TMP/data/trash" | grep -q "$ID" \
  && ok "deletes it to the trash" || fail "delete"

# 4. the guard
code=$(curl -s -o /dev/null -w '%{http_code}' -H 'Host: evil.example' "$BASE/api/info")
[ "$code" = 403 ] && ok "refuses a foreign host" || fail "a foreign Host got $code"
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST -H 'Origin: https://evil.example' -H 'Sec-Fetch-Site: cross-site' "$BASE/api/sync")
[ "$code" = 403 ] && ok "refuses a cross-site write" || fail "a cross-site POST got $code"

# 5. it stops cleanly
kill "$PID"
i=0
while kill -0 "$PID" 2>/dev/null; do
  i=$((i + 1)); [ $i -gt 20 ] && fail "it didn't stop within 10 s"
  sleep 0.5
done
PID=""
ok "stops cleanly"
echo "smoke: all $pass checks passed"
