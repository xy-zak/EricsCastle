package web

import (
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing"

	"ericscastle/internal/index"
)

// The catalogs in i18n/: every language has the same files and keys as the source, with the same {holes} and tags,
// and every key the UI's code names is there.

func readCatalogs(t *testing.T, code string) map[string]map[string]string {
	t.Helper()
	files, _ := fs.Glob(FS, "i18n/"+code+"/*.js")
	out := map[string]map[string]string{}
	for _, f := range files {
		b, _ := fs.ReadFile(FS, f)
		c, err := ParseCatalog(b)
		if err != nil {
			t.Errorf("%s: %v", f, err)
			continue
		}
		name := strings.TrimSuffix(filepath.Base(f), ".js")
		for k := range c {
			if !strings.HasPrefix(k, name+".") {
				t.Errorf("%s: %s should start with %q, the file's name", f, k, name+".")
			}
		}
		out[name] = c
	}
	return out
}

var (
	holeRe = regexp.MustCompile(`\{\w+\}`)
	tagRe  = regexp.MustCompile(`</?[a-z]+[^>]*>`)
	// a language folder's name is used as a BCP-47 tag (Intl.PluralRules(LANG)), so it needs a hyphen, not an underscore
	langTag = regexp.MustCompile(`^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$`)
)

func sorted(s []string) []string { slices.Sort(s); return s }

// a key's .zero/.two/.few/.many forms may be added by a language whose plurals need them (Polish, Arabic…)
var pluralForm = regexp.MustCompile(`\.(zero|two|few|many)$`)

// Space-joined lists a module splits on " ": one word more or less shifts every entry after it.
var wordLists = map[string]int{"app.months": 12, "app.monthsLong": 12, "progress.weekdays": 7, "progress.weekdaysLong": 7}

// holesMatch: s has English's {holes}, except that a .one form may drop the count ("a game", "yesterday").
func holesMatch(en, s string, one bool) bool {
	a, b := sorted(holeRe.FindAllString(en, -1)), sorted(holeRe.FindAllString(s, -1))
	if !one {
		return slices.Equal(a, b)
	}
	if len(b) > len(a) {
		return false
	}
	for _, h := range b {
		i := slices.Index(a, h)
		if i < 0 {
			return false
		}
		a = slices.Delete(a, i, i+1)
	}
	for _, h := range a {
		if h != "{n}" && h != "{count}" {
			return false
		}
	}
	return true
}

func TestCatalogs(t *testing.T) {
	src := readCatalogs(t, Source)
	if len(src) == 0 {
		t.Fatal("no catalogs in i18n/" + Source)
	}
	// the browser's FILES are the source's files, but for server.js (the server's alone)
	m := regexp.MustCompile(`export const FILES = \[([^\]]*)\]`).FindSubmatch(must(fs.ReadFile(FS, "i18n/i18n.js")))
	if m == nil {
		t.Fatal("i18n.js: no FILES")
	}
	var browser []string
	for _, f := range strings.Split(string(m[1]), ",") {
		browser = append(browser, strings.Trim(strings.TrimSpace(f), `"`))
	}
	want := slices.DeleteFunc(slices.Collect(maps.Keys(src)), func(f string) bool { return f == "server" })
	if !slices.Equal(sorted(browser), sorted(want)) {
		t.Errorf("i18n.js loads %v, but i18n/%s has %v (and server)", browser, Source, want)
	}

	langs := Languages()
	if len(langs) < 2 {
		t.Errorf("Languages() = %v", langs)
	}
	for _, l := range langs {
		if l.Name == l.Code {
			t.Errorf("i18n/%s: app.language should name the language in itself (Deutsch, Français…)", l.Code)
		}
		if !langTag.MatchString(l.Code) {
			t.Errorf("i18n/%s: a language folder must be a BCP-47 tag like pt-BR (a hyphen, not an underscore)", l.Code)
		}
	}
	for file, words := range src {
		for k, n := range wordLists {
			if s, ok := words[k]; ok && len(strings.Fields(s)) != n {
				t.Errorf("i18n/%s/%s.js: %s should be %d space-separated words, has %d", Source, file, k, n, len(strings.Fields(s)))
			}
		}
	}
	for _, l := range langs {
		if l.Code == Source {
			continue
		}
		cats := readCatalogs(t, l.Code)
		for file, words := range src {
			theirs, ok := cats[file]
			if !ok {
				t.Errorf("i18n/%s has no %s.js", l.Code, file)
				continue
			}
			var missing, extra []string
			for k, en := range words {
				s, ok := theirs[k]
				if !ok || s == "" {
					missing = append(missing, k)
					continue
				}
				if k == "app.language" {
					continue
				}
				if !holesMatch(en, s, strings.HasSuffix(k, ".one")) {
					t.Errorf("i18n/%s/%s.js: %s has %v, English has %v", l.Code, file, k, sorted(holeRe.FindAllString(s, -1)), sorted(holeRe.FindAllString(en, -1)))
				}
				if n, ok := wordLists[k]; ok && len(strings.Fields(s)) != n {
					t.Errorf("i18n/%s/%s.js: %s should be %d space-separated words, has %d", l.Code, file, k, n, len(strings.Fields(s)))
				}
				if a, b := sorted(tagRe.FindAllString(en, -1)), sorted(tagRe.FindAllString(s, -1)); !slices.Equal(a, b) {
					t.Errorf("i18n/%s/%s.js: %s has the tags %v, English has %v", l.Code, file, k, b, a)
				}
			}
			for k, s := range theirs {
				if _, ok := words[k]; ok {
					continue
				}
				if base := pluralForm.ReplaceAllString(k, ""); base != k {
					if other, ok := words[base+".other"]; ok {
						// a form the language adds for its plurals: the same holes as the .other form
						if a, b := sorted(holeRe.FindAllString(other, -1)), sorted(holeRe.FindAllString(s, -1)); !slices.Equal(a, b) {
							t.Errorf("i18n/%s/%s.js: %s has %v, English's %s.other has %v", l.Code, file, k, b, base, a)
						}
						continue
					}
				}
				extra = append(extra, k)
			}
			if len(missing) > 0 {
				t.Errorf("i18n/%s/%s.js hasn't translated %d of English's words yet: %s", l.Code, file, len(missing), strings.Join(sorted(missing), ", "))
			}
			if len(extra) > 0 {
				t.Errorf("i18n/%s/%s.js has words English doesn't: %s", l.Code, file, strings.Join(sorted(extra), ", "))
			}
		}
		for file := range cats {
			if _, ok := src[file]; !ok {
				t.Errorf("i18n/%s/%s.js: English has no such file", l.Code, file)
			}
		}
	}
}

// Every ending and speed the index can name has its catalog word in every language, since the views build the key
// from the server's word: Analyse writes analyse.ending.<ending> with no fallback, Progress's endings tally shows
// every ending but the two it leaves out (aborted, noStart), and a speed is named in Library and Analyse.
func TestCatalogEndingsAndSpeeds(t *testing.T) {
	var need []string
	for _, e := range index.Endings {
		need = append(need, "analyse.ending."+e)
		if e != "aborted" && e != "noStart" {
			need = append(need, "progress.ending."+e)
		}
	}
	for _, s := range index.Speeds {
		need = append(need, "library.speed."+s, "analyse.speed."+s)
	}
	for _, l := range Languages() {
		all := map[string]string{}
		for _, c := range readCatalogs(t, l.Code) {
			maps.Copy(all, c)
		}
		for _, k := range need {
			if all[k] == "" {
				t.Errorf("i18n/%s: no words for %q, which the index can name", l.Code, k)
			}
		}
	}
}

// Progress's bins are Go constants (index.MoveBins, Stretches, ClockBins) with catalog words the JS builds the key
// for: one word per bin. A changed constant fails here instead of drawing an undefined label.
func TestCatalogProgressBins(t *testing.T) {
	var need []string
	for i := range index.Stretches {
		need = append(need, "progress.spent.s"+strconv.Itoa(i))
	}
	for i := 0; i <= len(index.ClockBins); i++ {
		need = append(need, "progress.clock.c"+strconv.Itoa(i), "progress.clock.c"+strconv.Itoa(i)+"Long")
	}
	for _, l := range Languages() {
		all := map[string]string{}
		for _, c := range readCatalogs(t, l.Code) {
			maps.Copy(all, c)
		}
		for _, k := range need {
			if all[k] == "" {
				t.Errorf("i18n/%s: no words for %q, a bin the index sends", l.Code, k)
			}
		}
	}
}

func must[T any](v T, err error) T {
	if err != nil {
		panic(err)
	}
	return v
}

// Every t("…"), th("…") and has("…") in the UI's code, and every data-t in its HTML, names a key the source has
// (or its plural forms).
func TestCatalogKeysUsed(t *testing.T) {
	en := map[string]string{}
	for _, c := range readCatalogs(t, Source) {
		maps.Copy(en, c)
	}
	use := regexp.MustCompile(`\b(?:t|th|has)\(\s*"([a-z][A-Za-z0-9]*(?:\.[A-Za-z0-9]+)+)"|\bdata-t(?:-label)?="([^"]+)"`)
	err := filepath.WalkDir(".", func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() || !strings.HasSuffix(p, ".js") && !strings.HasSuffix(p, ".html") || strings.HasPrefix(p, "vendor") || strings.HasPrefix(p, "i18n/") && strings.Count(p, "/") > 1 {
			return err
		}
		b, err := os.ReadFile(p)
		if err != nil {
			return err
		}
		for i, line := range strings.Split(string(b), "\n") {
			if strings.HasPrefix(strings.TrimSpace(line), "//") {
				continue // a comment's example
			}
			for _, m := range use.FindAllStringSubmatch(line, -1) {
				k := m[1] + m[2]
				if _, ok := en[k]; ok {
					continue
				}
				if _, ok := en[k+".other"]; ok {
					continue
				}
				t.Errorf("%s:%d: no words for %q in i18n/%s", p, i+1, k, Source)
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

func TestParseCatalog(t *testing.T) {
	good := "// a comment\n\nexport default {\n  // a section\n  \"app.tab.play\": \"Play\",\n  \"app.q\": \"\\\"Quoted\\\" · {n}\",\n};\n"
	c, err := ParseCatalog([]byte(good))
	if err != nil || c["app.tab.play"] != "Play" || c["app.q"] != `"Quoted" · {n}` {
		t.Fatalf("ParseCatalog = %v, %v", c, err)
	}
	for _, bad := range []string{
		"",
		"export default {\n  \"app.a\": \"A\"\n};",                       // no comma
		"export default {\n  app: \"A\",\n};",                            // unquoted key
		"export default {\n  \"app.a\": 'A',\n};",                        // not a JSON string
		"export default {\n  \"app.a\": \"A\",\n  \"app.a\": \"B\",\n};", // twice
		"export default {\n  \"app.a\": \"A\",\n",                        // never closed
		"const x = 1;\nexport default {\n};",
	} {
		if _, err := ParseCatalog([]byte(bad)); err == nil {
			t.Errorf("ParseCatalog(%q) didn't fail", bad)
		}
	}
}
