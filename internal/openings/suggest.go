package openings

import (
	"cmp"
	"regexp"
	"slices"
	"strings"
	"sync"
)

// Suggestion is an opening name offered as you type, with its ECO code (the first of its codes that fits).
type Suggestion struct {
	ECO    string `json:"eco"`
	Name   string `json:"name"`
	Family bool   `json:"family"` // the part of names before ":" ("Sicilian Defense"), which has variations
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

// ecoLike is a query that is an ECO prefix ("B", "B9", "B90"), as the library's Opening filter reads it.
var ecoLike = regexp.MustCompile(`^[A-Ea-e]\d{0,2}$`)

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
			if fam = strings.TrimSpace(fam); !ok || codes[fam] != nil {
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
		for name, cs := range codes {
			n := nameCodes{Suggestion: Suggestion{Name: name, Family: !strings.Contains(name, ":")}, lower: strings.ToLower(name)}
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
	if ecoLike.MatchString(q) {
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
			for _, w := range words {
				if !strings.Contains(n.lower, w) {
					ok = false
					break
				}
			}
		}
		if ok {
			out = append(out, s)
		}
	}
	return out
}
