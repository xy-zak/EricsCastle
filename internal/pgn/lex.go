package pgn

import (
	"strings"
)

type tokKind int

const (
	tEOF     tokKind = iota
	tTag             // [Name "value"]: name, val
	tComment         // {…} or ;… : val is the text
	tOpen            // (
	tClose           // )
	tNAG             // $12
	tSymbol          // move numbers, moves, results: val
	tError           // val is the message
)

type token struct {
	kind       tokKind
	name, val  string
	line       int // line of the token's first character
	start, end int // byte offsets in the text
}

// lexer splits PGN text into tokens. It never fails outright: a broken tag
// or an unclosed comment becomes a tError token, and lexing carries on so
// later games can still be read.
type lexer struct {
	s    string
	i    int
	line int
}

func newLexer(s string) *lexer { return &lexer{s: s, line: 1} }

// symbolStop reports whether c ends a symbol token.
func symbolStop(c byte) bool {
	switch c {
	case ' ', '\t', '\n', '\r', '\v', '\f', '{', '}', '(', ')', '[', ']', ';', '"', '$':
		return true
	}
	return false
}

func (l *lexer) next() token {
	for l.i < len(l.s) {
		c := l.s[l.i]
		switch {
		case c == '\n':
			l.line++
			l.i++
		case c == ' ' || c == '\t' || c == '\r' || c == '\v' || c == '\f':
			l.i++
		case c == '%' && (l.i == 0 || l.s[l.i-1] == '\n'):
			l.skipLine() // escape line: ignored by definition
		default:
			return l.token()
		}
	}
	return token{kind: tEOF, line: l.line, start: l.i, end: l.i}
}

func (l *lexer) skipLine() {
	for l.i < len(l.s) && l.s[l.i] != '\n' {
		l.i++
	}
}

func (l *lexer) token() token {
	t := token{line: l.line, start: l.i}
	c := l.s[l.i]
	switch c {
	case '[':
		l.tag(&t)
	case '{':
		end := strings.IndexByte(l.s[l.i+1:], '}')
		if end < 0 {
			t.kind, t.val = tError, "a comment opened with { is never closed"
			l.line += strings.Count(l.s[l.i:], "\n")
			l.i = len(l.s)
			break
		}
		body := l.s[l.i+1 : l.i+1+end]
		l.line += strings.Count(body, "\n")
		l.i += end + 2
		t.kind, t.val = tComment, body
	case ';':
		start := l.i + 1
		l.skipLine()
		t.kind, t.val = tComment, l.s[start:l.i]
	case '(':
		l.i++
		t.kind = tOpen
	case ')':
		l.i++
		t.kind = tClose
	case '$':
		l.i++
		start := l.i
		for l.i < len(l.s) && l.s[l.i] >= '0' && l.s[l.i] <= '9' {
			l.i++
		}
		t.kind, t.val = tNAG, l.s[start:l.i]
		if t.val == "" {
			t.kind, t.val = tError, "a $ must be followed by a number (a NAG)"
		}
	case ']', '}', '"':
		l.i++
		t.kind, t.val = tError, "there's a stray "+string(c)+" outside a tag or comment"
	default:
		for l.i < len(l.s) && !symbolStop(l.s[l.i]) {
			l.i++
		}
		t.kind, t.val = tSymbol, l.s[t.start:l.i]
	}
	t.end = l.i
	return t
}

// tag reads [Name "value"], allowing extra spaces and \" or \\ escapes.
// A broken tag becomes a tError and the rest of its line is skipped.
func (l *lexer) tag(t *token) {
	fail := func(msg string) {
		t.kind, t.val = tError, msg
		l.skipLine()
	}
	l.i++ // [
	l.spaces()
	start := l.i
	for l.i < len(l.s) && isNameChar(l.s[l.i]) {
		l.i++
	}
	t.name = l.s[start:l.i]
	if t.name == "" {
		fail("a tag must look like [Name \"value\"]")
		return
	}
	l.spaces()
	if l.i >= len(l.s) || l.s[l.i] != '"' {
		fail("the " + t.name + " tag's value must be in double quotes")
		return
	}
	l.i++
	var b strings.Builder
	for {
		if l.i >= len(l.s) || l.s[l.i] == '\n' {
			fail("the " + t.name + " tag's value is missing its closing quote")
			return
		}
		c := l.s[l.i]
		if c == '\\' && l.i+1 < len(l.s) && (l.s[l.i+1] == '"' || l.s[l.i+1] == '\\') {
			b.WriteByte(l.s[l.i+1])
			l.i += 2
			continue
		}
		l.i++
		if c == '"' {
			break
		}
		b.WriteByte(c)
	}
	l.spaces()
	if l.i >= len(l.s) || l.s[l.i] != ']' {
		fail("the " + t.name + " tag is missing its closing ]")
		return
	}
	l.i++
	t.kind, t.val = tTag, b.String()
}

// spaces skips spaces and tabs (not newlines: a tag is on one line).
func (l *lexer) spaces() {
	for l.i < len(l.s) && (l.s[l.i] == ' ' || l.s[l.i] == '\t') {
		l.i++
	}
}

func isNameChar(c byte) bool {
	return c == '_' || c == '-' || c >= '0' && c <= '9' || c >= 'A' && c <= 'Z' || c >= 'a' && c <= 'z'
}
