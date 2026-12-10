package wikibooks

import (
	"html"
	"regexp"
	"strings"
	"unicode"
)

// Wikitext to plain text, kept simple and safe (docs/STUDY.md, step 10). The output is plain text, never HTML: a
// page is read, not rendered, so nothing a page says can reach the browser as markup.
//
// What becomes of each part of a page:
//
//   - a link [[target|label]] is its label ([[target]]: the target's last part); files, images and categories go;
//   - an external link [url label] is its label, a bare [url] goes;
//   - bold and italic marks ('''x''', ''x'') go; HTML tags go with their content kept, except references (<ref>),
//     comments, tables, gallery, math, pre, source, which go with it;
//   - every template {{…}} goes, understood or not (the position header and the theory table are read apart, in
//     page.go, before this runs; {{Chess/board…}} is a diagram and the board is ours);
//   - a heading becomes a short paragraph of its own, except the page's first heading when no text comes before it
//     (it repeats the title); the sections References, See also, Theory table, Notes, External links and
//     Further reading end the text;
//   - a list item is a paragraph beginning "• "; a wikitable {| … |} goes;
//   - HTML entities are decoded last, and control characters dropped.

var (
	reComment   = regexp.MustCompile(`(?s)<!--.*?-->`)
	reRefBlock  = regexp.MustCompile(`(?is)<ref\b[^>]*?>.*?</ref\s*>`)
	reRefEmpty  = regexp.MustCompile(`(?i)<ref\b[^>]*/>`)
	reDropTags  = regexp.MustCompile(`(?is)<(table|gallery|math|pre|source|syntaxhighlight|score|timeline|imagemap|noinclude|includeonly|style|script)\b[^>]*>.*?</\s*(?:table|gallery|math|pre|source|syntaxhighlight|score|timeline|imagemap|noinclude|includeonly|style|script)\s*>`)
	reBlockTag  = regexp.MustCompile(`(?i)</?(?:blockquote|div|p|center)\b[^>]*>`)
	reBR        = regexp.MustCompile(`(?i)<br\s*/?>`)
	reTag       = regexp.MustCompile(`</?[A-Za-z][^<>]*>`)
	reBold      = regexp.MustCompile(`'{2,5}`)
	reExtLink   = regexp.MustCompile(`\[(?:https?:|ftp:|mailto:)?//[^\s\]]*(?:\s+([^\]]*))?\]`)
	reSpaces    = regexp.MustCompile(`[ \t\f\v\x{a0}]+`)
	reHeading   = regexp.MustCompile(`^(={2,6})\s*(.*?)\s*={2,6}\s*$`)
	reMagic     = regexp.MustCompile(`__[A-Z]+__`)
	reHRule     = regexp.MustCompile(`^-{4,}\s*$`)
	reBadChars  = regexp.MustCompile(`[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]`)
	reWikitable = regexp.MustCompile(`(?s)\{\|.*?\|\}`)
)

// endSections are the headings after which a page has no more prose.
var endSections = map[string]bool{
	"references": true, "see also": true, "theory table": true, "notes": true, "external links": true,
	"further reading": true, "footnotes": true, "sources": true,
}

// maxParagraphs and maxParagraph bound what a page can give: far above any real page (the largest are about 60
// paragraphs of 1,500 characters), there only so a broken one can't fill the cache.
const (
	maxParagraphs = 400
	maxParagraph  = 6000
)

// PlainText turns a page's wikitext into plain paragraphs (see the notes above).
func PlainText(wikitext string) []string {
	s := strings.ReplaceAll(wikitext, "\r\n", "\n")
	s = reComment.ReplaceAllString(s, "")
	s = reRefBlock.ReplaceAllString(s, "")
	s = reRefEmpty.ReplaceAllString(s, "")
	s = reDropTags.ReplaceAllString(s, "")
	s = reWikitable.ReplaceAllString(s, "")
	s = reBlockTag.ReplaceAllString(s, "\n\n") // a quotation or a box is a paragraph of its own
	s = stripNested(s, "{{", "}}")
	s = stripFiles(s)

	var paras []para
	var cur []string // the lines of the paragraph being read
	flush := func() {
		if len(cur) > 0 {
			if t := clean(strings.Join(cur, " ")); t != "" {
				paras = append(paras, para{text: t})
			}
			cur = cur[:0]
		}
	}
	sawProse := false
	for _, line := range strings.Split(s, "\n") {
		line = strings.TrimRight(line, " \t")
		trim := strings.TrimSpace(line)
		switch {
		case trim == "":
			flush()
		case reHRule.MatchString(trim):
			flush()
		case reHeading.MatchString(trim):
			flush()
			h := reHeading.FindStringSubmatch(trim)
			text := clean(h[2])
			if endSections[strings.ToLower(text)] {
				return finish(paras)
			}
			if text != "" && (sawProse || len(h[1]) > 2) {
				paras = append(paras, para{text: text, heading: true})
			}
		case strings.HasPrefix(trim, "*") || strings.HasPrefix(trim, "#"):
			flush()
			if t := clean(strings.TrimLeft(trim, "*# \t")); t != "" {
				paras = append(paras, para{text: "• " + t})
				sawProse = true
			}
		case strings.HasPrefix(trim, ":") || strings.HasPrefix(trim, ";"):
			flush()
			if t := clean(strings.TrimLeft(trim, ":; \t")); t != "" {
				paras = append(paras, para{text: t})
				sawProse = true
			}
		case strings.HasPrefix(trim, "{|") || strings.HasPrefix(trim, "|") || strings.HasPrefix(trim, "!"):
			// a piece of a table the regexp above didn't match whole
		default:
			cur = append(cur, trim)
			sawProse = true
		}
	}
	flush()
	return finish(paras)
}

// para is a paragraph and whether it was made from a heading.
type para struct {
	text    string
	heading bool
}

// finish drops a heading with nothing under it (the next paragraph is a heading too, or there is none), which is
// only noise, and caps the count.
func finish(paras []para) []string {
	out := []string{}
	for i, p := range paras {
		if p.heading && (i+1 >= len(paras) || paras[i+1].heading) {
			continue
		}
		out = append(out, p.text)
	}
	if len(out) > maxParagraphs {
		out = out[:maxParagraphs]
	}
	return out
}

// clean is one paragraph's inline markup made plain.
func clean(s string) string {
	s = reMagic.ReplaceAllString(s, "")
	s = reBR.ReplaceAllString(s, " ")
	s = reTag.ReplaceAllString(s, "")
	s = linksToText(s)
	s = reExtLink.ReplaceAllStringFunc(s, func(m string) string {
		return strings.TrimSpace(reExtLink.FindStringSubmatch(m)[1])
	})
	s = reBold.ReplaceAllString(s, "")
	s = html.UnescapeString(s)
	s = reBadChars.ReplaceAllString(s, "")
	s = reSpaces.ReplaceAllString(s, " ")
	s = strings.TrimSpace(s)
	if r := []rune(s); len(r) > maxParagraph {
		s = string(r[:maxParagraph]) + "…"
	}
	// no letter or digit left: a stray mark
	if !strings.ContainsFunc(s, func(r rune) bool { return unicode.IsLetter(r) || unicode.IsDigit(r) }) {
		return ""
	}
	return s
}

// linksToText turns every [[target|label]] into its label and [[target]] into its readable target (the last part
// of a path, "Chess Opening Theory/1. e4" → "1. e4"; a "w:" or "wikipedia:" prefix goes), nested links in a
// label included.
func linksToText(s string) string {
	for i := 0; i < 8; i++ { // links inside links
		open := strings.LastIndex(s, "[[")
		if open < 0 {
			break
		}
		end := strings.Index(s[open:], "]]")
		if end < 0 {
			break
		}
		inner := s[open+2 : open+end]
		s = s[:open] + linkText(inner) + s[open+end+2:]
	}
	return s
}

func linkText(inner string) string {
	target, label, hasLabel := strings.Cut(inner, "|")
	if hasLabel {
		if label = strings.TrimSpace(label); label != "" {
			return label
		}
	}
	t := strings.TrimSpace(target)
	t = strings.TrimPrefix(t, ":")
	if i := strings.IndexByte(t, ':'); i > 0 && i < 14 && !strings.ContainsAny(t[:i], " /") {
		t = t[i+1:] // "w:Wilhelm Steinitz", "wikipedia:…"
	}
	t = strings.TrimRight(t, "/")
	if i := strings.LastIndexByte(t, '/'); i >= 0 {
		t = t[i+1:]
	}
	if i := strings.IndexByte(t, '#'); i >= 0 {
		t = t[:i]
	}
	if strings.Trim(t, ". ") == "" { // a link to "../", the parent: it has no words
		return ""
	}
	return strings.TrimSpace(t)
}

// stripFiles removes [[File:…]], [[Image:…]], [[Category:…]] and the like, captions with links inside included.
func stripFiles(s string) string {
	for _, p := range []string{"[[File:", "[[Image:", "[[Category:", "[[file:", "[[image:", "[[category:", "[[Media:"} {
		for {
			i := strings.Index(s, p)
			if i < 0 {
				break
			}
			end := matchEnd(s, i, "[[", "]]")
			if end < 0 {
				s = s[:i] + s[i+len(p):]
				continue
			}
			s = s[:i] + s[end:]
		}
	}
	return s
}

// matchEnd is the index just past the closer that matches the opener at s[i:], counting nested pairs, or -1.
func matchEnd(s string, i int, open, close string) int {
	depth := 0
	for j := i; j < len(s); {
		switch {
		case strings.HasPrefix(s[j:], open):
			depth++
			j += len(open)
		case strings.HasPrefix(s[j:], close):
			depth--
			j += len(close)
			if depth == 0 {
				return j
			}
		default:
			j++
		}
	}
	return -1
}

// stripNested removes every open…close pair, nested ones with it. An opener that is never closed is dropped alone.
func stripNested(s, open, close string) string {
	var b strings.Builder
	for i := 0; i < len(s); {
		if strings.HasPrefix(s[i:], open) {
			if end := matchEnd(s, i, open, close); end >= 0 {
				i = end
				continue
			}
			i += len(open)
			continue
		}
		b.WriteByte(s[i])
		i++
	}
	return b.String()
}
