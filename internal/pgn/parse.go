package pgn

import (
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/corentings/chess/v2"

	"ericscastle/internal/msg"
)

// Parse reads every game in text, replaying each mainline to check it and
// to give every ply its SAN, UCI and FEN. A game that can't be read is
// reported in the errors and skipped; the games around it are still read.
func Parse(text string) ([]*Game, []*Error) { return collect(text, true) }

// Each is Parse that hands over the games one at a time, as each is read,
// instead of keeping them all: a big file costs one game's plies at a time.
// The games are numbered as Parse numbers them.
func Each(text string, fn func(*Game)) []*Error { return parse(text, true, fn) }

// GameAt is the game of text that Parse numbers n, read in full: the games before it are only split, not
// replayed, so the last game of a long file costs one game. Its Number and Line are the file's, so a tree built
// from it (TreeOf) counts its warnings' lines in the file. nil when text has no game n, or it can't be read.
func GameAt(text string, n int) *Game {
	var at *Game
	parse(text, false, func(g *Game) {
		if at == nil && g.Number == n {
			at = g
		}
	})
	if at == nil {
		return nil
	}
	games, _ := Parse(at.Raw)
	if len(games) == 0 {
		return nil
	}
	g := games[0]
	g.Number, g.Line = at.Number, at.Line
	return g
}

// ParseHeaders is a fast Parse for indexing: tags, result, comments, clocks
// and the mainline's moves as written, without checking that they are
// legal. Ply.SAN is the text as written; UCI, FEN and Key are empty.
func ParseHeaders(text string) ([]*Game, []*Error) { return collect(text, false) }

// Why a game can't be read: fragments, each shown after the game and line (Error).
var (
	errUnclosedComment   = msg.New("server.pgn.unclosedComment", "a comment opened with { is never closed")
	errNAG               = msg.New("server.pgn.nag", "a $ must be followed by a number (a NAG)")
	errStray             = msg.New("server.pgn.stray", "there's a stray {char} outside a tag or comment")
	errTagForm           = msg.New("server.pgn.tagForm", `a tag must look like [Name "value"]`)
	errTagQuotes         = msg.New("server.pgn.tagQuotes", "the {tag} tag's value must be in double quotes")
	errTagQuote          = msg.New("server.pgn.tagQuote", "the {tag} tag's value is missing its closing quote")
	errTagBracket        = msg.New("server.pgn.tagBracket", "the {tag} tag is missing its closing ]")
	errUnclosedVariation = msg.New("server.pgn.unclosedVariation", "a variation opened with ( is never closed")
	errVariant           = msg.New("server.pgn.variant", `the variant "{variant}" isn't supported, only standard chess`)
	errFENTag            = msg.New("server.pgn.fenTag", "the FEN tag isn't a valid position")
	errVariationFirst    = msg.New("server.pgn.variationFirst", "a variation can't come before the first move")
	errStrayClose        = msg.New("server.pgn.strayClose", "there's a ) without a matching (")
	errNullMove          = msg.New("server.pgn.nullMove", "null moves (--) aren't supported")
	errAtMove            = msg.New("server.pgn.atMove", "{label} {why}") // "12... Qxh7 isn't a legal move here"
)

func collect(text string, replay bool) ([]*Game, []*Error) {
	var games []*Game
	errs := parse(text, replay, func(g *Game) { games = append(games, g) })
	return games, errs
}

func parse(text string, replay bool, emit func(*Game)) []*Error {
	text = normalise(text)
	p := &parser{lex: newLexer(text), text: text, replay: replay, emit: emit}
	p.run()
	return p.errs
}

type parser struct {
	lex    *lexer
	text   string
	replay bool
	emit   func(*Game) // called with each game read
	errs   []*Error
	number int // games seen so far

	// the game being read
	g        *Game
	start    int  // byte offset of its first token
	end      int  // byte offset after its last token
	inMoves  bool // its movetext has started
	depth    int  // variation depth
	failed   bool // an error was reported; skip to the game's end
	pos      *chess.Position
	prev     *chess.Position // the position before the last mainline move (a RAV leaves from it)
	tagLines map[string]int

	// the top-level variation being read (depth 1): its moves replayed on their own, from varPos
	varAt    int
	varPos   *chess.Position
	varPlies []Ply
	varBad   bool // one of its moves didn't replay: the whole variation is skipped
	inVar    bool
	ravs     int // the top-level RAVs begun so far, replayed or not (Variation.N)
}

func (p *parser) run() {
	for {
		t := p.lex.next()
		if t.kind == tEOF {
			if p.g != nil {
				p.cutOff(t.line)
			}
			return
		}
		// A tag after movetext begins the next game, even when the last one
		// didn't end with a result. So does a broken tag: it belongs to the
		// next game, which it spoils, not to the one before.
		if p.g != nil && p.inMoves && (t.kind == tTag || t.kind == tError && p.text[t.start] == '[') {
			p.cutOff(t.line)
		}
		if p.g == nil {
			p.begin(t)
		}
		p.end = t.end
		if t.kind == tError {
			p.fail(t.line, t.err)
			continue
		}
		if t.kind == tTag {
			if !p.failed {
				p.g.Tags = append(p.g.Tags, Tag{t.name, t.val})
				if _, ok := p.tagLines[t.name]; !ok {
					p.tagLines[t.name] = t.line
				}
			}
			continue
		}
		if !p.inMoves {
			p.inMoves = true
			if !p.failed {
				p.setup(t.line)
			}
		}
		// The result ends the game. After an error the variation depth isn't
		// tracked any more, so any result will do.
		if t.kind == tSymbol && (p.depth == 0 || p.failed) && isResult(t.val) {
			if p.g.Result == "" {
				p.g.Result = t.val
			}
			p.finish()
			continue
		}
		if p.failed {
			continue
		}
		p.movetext(t)
	}
}

func (p *parser) begin(t token) {
	p.number++
	p.g = &Game{Number: p.number, Line: t.line}
	p.start, p.end = t.start, t.end
	p.inMoves, p.depth, p.failed, p.pos = false, 0, false, nil
	p.prev = nil
	p.inVar, p.varPlies, p.varBad, p.varPos, p.ravs = false, nil, false, nil, 0
	p.tagLines = map[string]int{}
}

func (p *parser) fail(line int, err error) {
	if !p.failed {
		p.errs = append(p.errs, &Error{Game: p.g.Number, Line: line, Message: err.Error(), Err: err})
		p.failed = true
	}
}

// cutOff ends a game that stopped without a result, at the end of the text
// or where the next game's tags begin.
func (p *parser) cutOff(line int) {
	if p.depth > 0 {
		p.fail(line, errUnclosedVariation.With())
	}
	p.finish()
}

func (p *parser) finish() {
	g := p.g
	if !p.failed && len(g.Tags) == 0 && len(g.Plies) == 0 {
		// Only comments, or a stray result: an exporter's note before the
		// first game, a comment or a repeated result after one. None of
		// these is a game of its own, even with a result.
		p.g = nil
		p.number--
		return
	}
	if !p.failed && p.pos == nil {
		p.setup(g.Line) // a game with tags and no moves
	}
	p.g = nil
	if p.failed {
		return
	}
	// A stale [Result "*"] must not hide the movetext's finished result; a decisive tag still wins.
	tag := g.Tags.Get("Result")
	move := strings.ReplaceAll(g.Result, "½", "1/2")
	switch {
	case slices.Contains(Results, tag) && tag != "*":
		g.Result = tag
	case slices.Contains(Results, move):
		g.Result = move
	case slices.Contains(Results, tag):
		g.Result = tag
	default:
		g.Result = "*"
	}
	g.Raw = strings.TrimSpace(p.text[p.start:p.end])
	p.emit(g)
}

// setup reads the start position from the FEN tag and refuses variants
// other than standard chess.
func (p *parser) setup(line int) {
	g := p.g
	switch v := strings.ToLower(strings.TrimSpace(g.Tags.Get("Variant"))); v {
	case "", "standard", "chess", "from position", "fromposition":
	default:
		p.fail(p.lineOf("Variant", line), errVariant.With("variant", g.Tags.Get("Variant")))
		return
	}
	fen := g.Tags.Get("FEN")
	g.Start = StartFEN
	if !p.replay {
		if fen != "" {
			g.Start = fen
		}
		p.pos = &chess.Position{} // not used without replay
		return
	}
	pos, err := Position(fen)
	if err != nil {
		p.fail(p.lineOf("FEN", line), errFENTag.With())
		return
	}
	if fen != "" {
		g.Start = FEN(pos)
	}
	p.pos = pos
}

func (p *parser) lineOf(tag string, fallback int) int {
	if l, ok := p.tagLines[tag]; ok {
		return l
	}
	return fallback
}

func (p *parser) movetext(t token) {
	g := p.g
	switch t.kind {
	case tOpen:
		if len(g.Plies) == 0 && p.depth == 0 {
			p.fail(t.line, errVariationFirst.With())
			return
		}
		p.depth++
		if p.depth == 1 {
			p.ravs++
			p.startVariation()
		}
	case tClose:
		if p.depth == 0 {
			p.fail(t.line, errStrayClose.With())
			return
		}
		if p.depth == 1 {
			p.endVariation()
		}
		p.depth--
	case tComment:
		if p.depth == 1 {
			p.variationComment(t.val)
		} else if p.depth == 0 {
			p.comment(t.val)
		}
	case tNAG:
		// annotation glyphs are kept in Raw only
	case tSymbol:
		if p.depth == 1 {
			p.variationMove(t)
		} else if p.depth == 0 {
			p.symbol(t)
		}
	}
}

// startVariation begins reading a top-level RAV: PGN writes it after the mainline move it replaces, so it leaves
// from the ply before that move. Only a full parse (replay) has positions to replay it from; ParseHeaders skips them.
func (p *parser) startVariation() {
	if !p.replay || p.pos == nil || len(p.g.Plies) == 0 {
		return
	}
	p.varAt, p.varPos, p.varPlies, p.varBad, p.inVar = len(p.g.Plies)-1, p.prev, nil, false, true
}

// endVariation keeps the top-level RAV if every move of it replayed. Its nested RAVs were ignored.
func (p *parser) endVariation() {
	if !p.inVar {
		return
	}
	p.inVar = false
	if p.varBad || len(p.varPlies) == 0 {
		return
	}
	p.g.Variations = append(p.g.Variations, Variation{At: p.varAt, N: p.ravs, Plies: p.varPlies})
}

// variationMove replays one move of the top-level RAV on its own position. A move that doesn't replay drops the
// whole variation, but never fails the game: a variation is an annotation.
func (p *parser) variationMove(t token) {
	if !p.inVar {
		return
	}
	s := moveText(t.val)
	if s == "" {
		return
	}
	if p.varBad {
		return
	}
	if s == "--" || s == "Z0" {
		p.varBad = true
		return
	}
	m, err := DecodeSAN(p.varPos, s)
	if err != nil {
		p.varBad = true
		return
	}
	pl := Ply{SAN: SAN(p.varPos, m), UCI: UCI(m)}
	p.varPos = p.varPos.Update(m)
	pl.FEN, pl.Key = FEN(p.varPos), Key(p.varPos)
	p.varPlies = append(p.varPlies, pl)
}

// variationComment adds a comment (and its [%clk] / [%eval]) to the variation's last move.
func (p *parser) variationComment(text string) {
	if !p.inVar || len(p.varPlies) == 0 {
		return
	}
	withComment(&p.varPlies[len(p.varPlies)-1], text)
}

// moveText is a movetext symbol's move, or "" when it isn't a move: a move number, an annotation, a result or
// "e.p.".
func moveText(s string) string {
	if moveNumber.MatchString(s) {
		return ""
	}
	if m := numberedMove.FindStringSubmatch(s); m != nil {
		s = m[1]
	}
	if annotation.MatchString(s) || isResult(s) || s == "e.p." || s == "ep" {
		return ""
	}
	return strings.TrimRight(s, "!?")
}

var (
	moveNumber   = regexp.MustCompile(`^\d*\.+$|^\d+$`)
	numberedMove = regexp.MustCompile(`^\d+\.+(.+)$`)
	annotation   = regexp.MustCompile(`^[!?+\-=/∞±∓⩲⩱□]+$`)
)

func isResult(s string) bool {
	switch s {
	case "1-0", "0-1", "1/2-1/2", "½-½", "*":
		return true
	}
	return false
}

func (p *parser) symbol(t token) {
	s := t.val
	if moveNumber.MatchString(s) {
		return
	}
	if m := numberedMove.FindStringSubmatch(s); m != nil {
		s = m[1]
	}
	if s == "--" || s == "Z0" {
		p.fail(t.line, errNullMove.With())
		return
	}
	if annotation.MatchString(s) {
		return // !, ?!, +-, = …: the reader's opinion, not a move
	}
	if s == "e.p." || s == "ep" {
		return // "exd6 e.p.": the en passant capture is already the move before
	}
	san := strings.TrimRight(s, "!?")
	g := p.g
	if !p.replay {
		g.Plies = append(g.Plies, Ply{SAN: san})
		return
	}
	m, err := DecodeSAN(p.pos, san)
	if err != nil {
		p.fail(t.line, errAtMove.With("label", p.moveLabel(), "why", err))
		return
	}
	ply := Ply{SAN: SAN(p.pos, m), UCI: UCI(m)}
	p.prev = p.pos
	p.pos = p.pos.Update(m)
	ply.FEN, ply.Key = FEN(p.pos), Key(p.pos)
	g.Plies = append(g.Plies, ply)
}

// moveLabel numbers the move about to be played: "12." or "12...".
func (p *parser) moveLabel() string {
	f := strings.Fields(p.pos.String())
	if f[1] == "w" {
		return f[5] + "."
	}
	return f[5] + "..."
}

var (
	command  = regexp.MustCompile(`\[%(\w+)\s*([^\]]*)\]`)
	evalForm = regexp.MustCompile(`^(?:[+-]?\d+(?:\.\d+)?|#[+-]?\d+)$`)
)

// comment attaches a mainline comment to the last ply (or the game, before
// the first move), taking out [%clk] and [%eval] commands.
func (p *parser) comment(text string) {
	g := p.g
	if len(g.Plies) > 0 {
		withComment(&g.Plies[len(g.Plies)-1], text)
		return
	}
	text = strings.Join(strings.Fields(command.ReplaceAllString(text, " ")), " ")
	if text != "" {
		g.Comment = strings.TrimSpace(g.Comment + " " + text)
	}
}

// withComment adds a comment's words to ply, and its [%clk] and [%eval] to the ply's fields. The other commands
// (an engine's [%emt], say) are dropped.
func withComment(ply *Ply, text string) {
	for _, m := range command.FindAllStringSubmatch(text, -1) {
		arg := strings.TrimSpace(m[2])
		switch m[1] {
		case "clk":
			if ms, ok := parseClock(arg); ok {
				ply.Clock = &ms
			}
		case "eval":
			arg, _, _ = strings.Cut(arg, ",") // "0.32,25": the depth isn't kept
			arg = strings.TrimPrefix(arg, "+")
			if evalForm.MatchString(arg) {
				ply.Eval = arg
			}
		}
	}
	text = strings.Join(strings.Fields(command.ReplaceAllString(text, " ")), " ")
	if text != "" {
		ply.Comment = strings.TrimSpace(ply.Comment + " " + text)
	}
}

var clockForm = regexp.MustCompile(`^\d{1,3}(?::\d{1,2}){1,2}(?:\.\d{1,3})?$`)

// parseClock reads h:mm:ss, h:mm:ss.f or mm:ss into milliseconds. Only
// digits: ParseFloat alone would also take "Inf", "NaN" or "1e3".
func parseClock(s string) (int64, bool) {
	if !clockForm.MatchString(s) {
		return 0, false
	}
	var ms float64
	for _, part := range strings.Split(s, ":") {
		v, _ := strconv.ParseFloat(part, 64)
		ms = ms*60 + v
	}
	return int64(ms*1000 + 0.5), true
}
