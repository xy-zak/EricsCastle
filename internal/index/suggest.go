package index

import (
	"cmp"
	"slices"
	"strings"
)

// Suggestion is a player or an opening the library's search fields offer as you type.
type Suggestion struct {
	Value  string `json:"value"`
	Count  int    `json:"count"`            // games with it
	Bot    bool   `json:"bot,omitempty"`    // a player: an engine
	Mine   bool   `json:"mine,omitempty"`   // a player: one of your names
	Family bool   `json:"family,omitempty"` // an opening: a whole family ("Sicilian Defense"), not one variation
}

// MaxSuggestions is the most Suggest gives.
const MaxSuggestions = 12

// SuggestPlayers is the players whose names contain q (any case), the ones starting with it first, then the most
// games. With no q it is the players with the most games. Your names (names) are marked.
func (x *Index) SuggestPlayers(q string, names []string, limit int) []Suggestion {
	type p struct {
		name  string
		count int
		bot   bool
	}
	seen := map[string]*p{}
	add := func(name string, bot bool) {
		if name == "" || name == "?" {
			return
		}
		k := strings.ToLower(name)
		if seen[k] == nil {
			seen[k] = &p{name: name, bot: bot}
		}
		seen[k].count++
	}
	func() {
		x.mu.RLock()
		defer x.mu.RUnlock()
		for _, e := range x.entries {
			if e.Broken {
				continue
			}
			add(e.Row.White, e.Row.WhiteBot)
			if !strings.EqualFold(e.Row.Black, e.Row.White) {
				add(e.Row.Black, e.Row.BlackBot)
			}
		}
	}()
	mine := map[string]bool{}
	for _, n := range names {
		mine[strings.ToLower(n)] = true
	}
	var out []Suggestion
	for k, v := range seen {
		if strings.Contains(k, strings.ToLower(q)) {
			out = append(out, Suggestion{Value: v.name, Count: v.count, Bot: v.bot, Mine: mine[k] && !v.bot})
		}
	}
	return best(out, q, limit)
}

// SuggestOpenings is the openings in the library matching every word of q (any case): first the families (the
// name before its ":", such as "Sicilian Defense"), then the variations. With no q it is the families alone, the
// most played first: the main lines to start from.
func (x *Index) SuggestOpenings(q string, limit int) []Suggestion {
	words := strings.Fields(strings.ToLower(q))
	fams, vars := map[string]int{}, map[string]int{}
	func() {
		x.mu.RLock()
		defer x.mu.RUnlock()
		for _, e := range x.entries {
			if e.Broken || e.Row.Opening == "" {
				continue
			}
			fam, _, _ := strings.Cut(e.Row.Opening, ":")
			fams[strings.TrimSpace(fam)]++
			if fam != e.Row.Opening {
				vars[e.Row.Opening]++
			}
		}
	}()
	match := func(s string) bool {
		s = strings.ToLower(s)
		for _, w := range words {
			if !strings.Contains(s, w) {
				return false
			}
		}
		return true
	}
	var famOut, varOut []Suggestion
	for name, n := range fams {
		if match(name) {
			famOut = append(famOut, Suggestion{Value: name, Count: n, Family: true})
		}
	}
	if len(words) > 0 {
		for name, n := range vars {
			if match(name) {
				varOut = append(varOut, Suggestion{Value: name, Count: n})
			}
		}
	}
	famOut = best(famOut, q, limit)
	return append(famOut, best(varOut, q, limit-len(famOut))...)
}

// best sorts by: starts with q, then more games, then A to Z; and keeps the first limit.
func best(s []Suggestion, q string, limit int) []Suggestion {
	q = strings.ToLower(q)
	starts := func(v string) int {
		if q != "" && strings.HasPrefix(strings.ToLower(v), q) {
			return 0
		}
		return 1
	}
	slices.SortFunc(s, func(a, b Suggestion) int {
		return cmp.Or(cmp.Compare(starts(a.Value), starts(b.Value)), cmp.Compare(b.Count, a.Count), cmp.Compare(strings.ToLower(a.Value), strings.ToLower(b.Value)))
	})
	if limit <= 0 {
		return []Suggestion{}
	}
	if len(s) > limit {
		s = s[:limit]
	}
	if s == nil {
		s = []Suggestion{}
	}
	return s
}
