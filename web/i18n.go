package web

import (
	"encoding/json"
	"fmt"
	"io/fs"
	"maps"
	"path"
	"regexp"
	"slices"
	"strings"
	"sync"
)

// The app's words live in i18n/<language>/<file>.js, one folder per language (docs/TRANSLATING.md). The browser
// loads them itself (i18n/i18n.js). The server reads them for the sentences it sends (server.js) and for each
// language's name, so a language is there as soon as its folder is: no list to keep in step.
//
// A catalog is a JavaScript module in a strict form, so that Go can read it with no JavaScript parser:
//
//	// comments, and blank lines
//	export default {
//	  "app.tab.library": "Library",
//	  …
//	};
//
// one entry per line, each value a JSON string. The tests hold every catalog to it.

// Source is the language every other one is translated from, and the one used for anything not translated yet.
const Source = "en"

// Language is a folder of catalogs: its code (en, de, pt-BR…), the folder's name, and its name in itself.
type Language struct {
	Code string `json:"code"`
	Name string `json:"name"`
}

var entry = regexp.MustCompile(`^"([a-z][A-Za-z0-9]*(?:\.[A-Za-z0-9]+)+)":\s*(".*"),$`)

// ParseCatalog reads one catalog file: key → text.
func ParseCatalog(b []byte) (map[string]string, error) {
	out := map[string]string{}
	state := 0 // 0: before "export default {", 1: in it, 2: after "};"
	for i, line := range strings.Split(string(b), "\n") {
		t := strings.TrimSpace(line)
		if t == "" || strings.HasPrefix(t, "//") {
			continue
		}
		switch {
		case state == 0 && t == "export default {":
			state = 1
		case state == 1 && t == "};":
			state = 2
		case state == 1:
			m := entry.FindStringSubmatch(t)
			if m == nil {
				return nil, fmt.Errorf("line %d: expected \"key\": \"text\", with a comma", i+1)
			}
			var s string
			if err := json.Unmarshal([]byte(m[2]), &s); err != nil {
				return nil, fmt.Errorf("line %d: the text isn't a JSON string: %v", i+1, err)
			}
			if _, dup := out[m[1]]; dup {
				return nil, fmt.Errorf("line %d: %s is there twice", i+1, m[1])
			}
			out[m[1]] = s
		default:
			return nil, fmt.Errorf("line %d: unexpected %q", i+1, t)
		}
	}
	if state != 2 {
		return nil, fmt.Errorf("expected export default { … };")
	}
	return out, nil
}

var (
	catMu    sync.Mutex
	catalogs = map[string]map[string]string{} // language → every key of all its files
)

// catalog is every word of a language (nil if there's no such folder, or it can't be read). Read once, then kept.
func catalog(code string) map[string]string {
	catMu.Lock()
	defer catMu.Unlock()
	if c, ok := catalogs[code]; ok {
		return c
	}
	var all map[string]string
	if code != "" && !strings.ContainsAny(code, "/\\.") {
		files, _ := fs.Glob(FS, "i18n/"+code+"/*.js")
		for _, f := range files {
			b, err := fs.ReadFile(FS, f)
			if err != nil {
				continue
			}
			c, err := ParseCatalog(b)
			if err != nil {
				continue // the tests refuse a broken catalog; a running app does without it
			}
			if all == nil {
				all = map[string]string{}
			}
			maps.Copy(all, c)
		}
	}
	catalogs[code] = all
	return all
}

// Languages are the folders under i18n/ with words in them, by name.
func Languages() []Language {
	dirs, _ := fs.ReadDir(FS, "i18n")
	var out []Language
	for _, d := range dirs {
		if !d.IsDir() {
			continue
		}
		c := catalog(d.Name())
		if c == nil {
			continue
		}
		name := c["app.language"]
		if name == "" {
			name = d.Name()
		}
		out = append(out, Language{Code: d.Name(), Name: name})
	}
	slices.SortFunc(out, func(a, b Language) int { return strings.Compare(strings.ToLower(a.Name), strings.ToLower(b.Name)) })
	return out
}

// HasLanguage reports whether code is one of Languages.
func HasLanguage(code string) bool {
	return slices.ContainsFunc(Languages(), func(l Language) bool { return l.Code == code })
}

// Words looks keys up in one language's catalogs (msg.Words). The source language, or one there's no folder for,
// gives nothing, so the English written in the code is used.
func Words(code string) func(key string) (string, bool) {
	if code == Source || !HasLanguage(code) {
		return nil
	}
	c := catalog(code)
	return func(key string) (string, bool) {
		s, ok := c[key]
		return s, ok && s != ""
	}
}

// Files are the catalog files of a language, without .js: what i18n.js loads (all but server).
func Files(code string) []string {
	files, _ := fs.Glob(FS, "i18n/"+code+"/*.js")
	for i, f := range files {
		files[i] = strings.TrimSuffix(path.Base(f), ".js")
	}
	return files
}
