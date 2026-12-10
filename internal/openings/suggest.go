package openings

import (
	"cmp"
	"slices"
	"strconv"
	"strings"
	"sync"
)

// Suggestion is an opening name offered as you type, with its ECO code (the first of its codes that fits).
type Suggestion struct {
	ECO    string `json:"eco"`
	Name   string `json:"name"`
	Family bool   `json:"family"` // the part of names before ":" ("Sicilian Defense"), which has variations
	// PGN is the line that makes the name ("1. e4 c5 2. Nf3"): of a name with several lines the shortest, of a family
	// with no line of its own the moves all its variations share. Left out when there are none.
	PGN string `json:"pgn,omitempty"`
}

// movesText writes SAN moves with their numbers: "1. e4 e5 2. Nf3".
func movesText(sans []string) string {
	var b strings.Builder
	for i, s := range sans {
		if i > 0 {
			b.WriteByte(' ')
		}
		if i%2 == 0 {
			b.WriteString(strconv.Itoa(i/2+1) + ". ")
		}
		b.WriteString(s)
	}
	return b.String()
}

// lineFor is the moves for a name: the shortest of its own lines (the first when they are as long), else, for a family
// with no line of its own, the longest start its variations' lines all have. nil when there are none.
func lineFor(own, all [][]string) []string {
	if len(own) > 0 {
		best := own[0]
		for _, l := range own[1:] {
			if len(l) < len(best) {
				best = l
			}
		}
		return best
	}
	if len(all) == 0 {
		return nil
	}
	common := all[0]
	for _, l := range all[1:] {
		n := 0
		for n < len(common) && n < len(l) && common[n] == l[n] {
			n++
		}
		common = common[:n]
	}
	return common
}

// names are the list's names, each once with every ECO code it's under, and the families: built on first use.
var names struct {
	once sync.Once
	all  []nameCodes // families first, then variations, each alphabetical
}

type nameCodes struct {
	Suggestion
	codes []string // sorted
	lower string
}

func loadNames() {
	names.once.Do(func() {
		load()
		codes := map[string]map[string]bool{} // a name's ECO codes
		add := func(name, eco string) {
			if codes[name] == nil {
				codes[name] = map[string]bool{}
			}
			codes[name][eco] = true
		}
		families := map[string]map[string]bool{} // a family without an entry of its own: its variations' codes
		for _, e := range table.byKey {
			if e.named {
				add(e.Name, e.ECO)
			}
		}
		for name, cs := range codes {
			fam, _, ok := strings.Cut(name, ":")
			if fam = Family(fam); !ok || codes[fam] != nil {
				continue
			}
			if families[fam] == nil {
				families[fam] = map[string]bool{}
			}
			for c := range cs {
				families[fam][c] = true
			}
		}
		for fam, cs := range families {
			codes[fam] = cs
		}
		own := map[string][][]string{}   // a name's own lines
		under := map[string][][]string{} // a family's variations' lines
		for _, l := range table.lines {
			own[l.name] = append(own[l.name], l.sans)
			if fam, _, ok := strings.Cut(l.name, ":"); ok {
				fam = Family(fam)
				under[fam] = append(under[fam], l.sans)
			}
		}
		for name, cs := range codes {
			n := nameCodes{Suggestion: Suggestion{Name: name, Family: !strings.Contains(name, ":")}, lower: strings.ToLower(name)}
			if l := lineFor(own[name], under[name]); len(l) > 0 {
				n.PGN = movesText(l)
			}
			for c := range cs {
				n.codes = append(n.codes, c)
			}
			slices.Sort(n.codes)
			n.ECO = n.codes[0]
			names.all = append(names.all, n)
		}
		slices.SortFunc(names.all, func(a, b nameCodes) int {
			if a.Family != b.Family {
				if a.Family {
					return -1
				}
				return 1
			}
			return cmp.Or(cmp.Compare(a.lower, b.lower), cmp.Compare(a.Name, b.Name))
		})
	})
}

// Suggest offers up to limit names from the whole list for q: q an ECO prefix ("B9"), or every word of q (any
// case) in the name; families first, then variations, alphabetical. An empty q offers the families.
func Suggest(q string, limit int) []Suggestion {
	loadNames()
	q = strings.TrimSpace(q)
	eco := ""
	var words []string
	if ECOLike(q) {
		eco = strings.ToUpper(q)
	} else {
		words = strings.Fields(strings.ToLower(q))
	}
	out := []Suggestion{}
	for _, n := range names.all {
		if len(out) >= limit {
			break
		}
		s, ok := n.Suggestion, true
		if eco != "" {
			i := slices.IndexFunc(n.codes, func(c string) bool { return strings.HasPrefix(c, eco) })
			if ok = i >= 0; ok {
				s.ECO = n.codes[i]
			}
		} else {
			if !matchLower(n.lower, words) {
				ok = false
			}
		}
		if ok {
			out = append(out, s)
		}
	}
	return out
}
