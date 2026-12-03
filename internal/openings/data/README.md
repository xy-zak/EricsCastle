# Opening names

`a.tsv` … `e.tsv` are the Lichess opening list, copied unchanged from
<https://github.com/lichess-org/chess-openings> (commit `48a8c0e`, fetched
2026-12-03 from `https://raw.githubusercontent.com/lichess-org/chess-openings/master/{a..e}.tsv`).

They are dedicated to the public domain under
[CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/): no attribution
is required, and we give it anyway.

Each line is `eco <TAB> name <TAB> pgn`. To update, fetch the five files
again, run `go test ./internal/openings`, and change the commit and date above.
