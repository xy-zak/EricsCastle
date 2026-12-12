package store

import (
	"regexp"
	"runtime"
	"slices"
	"strings"
	"unicode/utf8"

	"ericscastle/internal/analysis"
	"ericscastle/internal/msg"
	"ericscastle/internal/useragent"
)

// Settings are the app's settings, kept in config.json.
type Settings struct {
	Theme     string `json:"theme"`     // system, light or dark
	Motion    string `json:"motion"`    // expressive, calm or off
	Lang      string `json:"lang"`      // the app's language: a folder of web/i18n (en, de…); the server checks it's one
	Coords    bool   `json:"coords"`    // file and rank letters on the board
	LegalDots bool   `json:"legalDots"` // dots on the squares a picked-up piece can go to
	AutoQueen bool   `json:"autoQueen"` // promote to a queen without asking
	// The engine: threads for both processes (0 = automatic: all cores but one) and the work engine's hash in MB.
	EngineThreads int `json:"engineThreads"`
	EngineHash    int `json:"engineHash"`
	// The names you play under (your Lichess username, the name you import games as): a game with one of them
	// on either side is yours in the library. Games played here are always yours.
	Names []string `json:"names"`
	// Game analysis: analyse new games in the background (when the engine is ready; it's never installed for this),
	// and the depth Analyse game, Analyse all selected and auto-analyse use (analysis.PresetNames).
	AutoAnalyse    bool   `json:"autoAnalyse"`
	AnalysisPreset string `json:"analysisPreset"`
	// An email address sent in the User-Agent of every request to Lichess and Chess.com, so they can reach whoever
	// runs the app before blocking it. Optional: "" sends none (useragent.ContactOK).
	Contact string `json:"contact"`
	// Look for a new version when the app starts (it asks GitHub; docs/UPDATES.md). On unless turned off: a config.json
	// without the key keeps this default.
	CheckUpdates bool `json:"checkUpdates"`
}

// SettingsPatch changes some settings: nil fields stay as they are.
type SettingsPatch struct {
	Theme     *string `json:"theme"`
	Motion    *string `json:"motion"`
	Lang      *string `json:"lang"`
	Coords    *bool   `json:"coords"`
	LegalDots *bool   `json:"legalDots"`
	AutoQueen *bool   `json:"autoQueen"`

	EngineThreads *int `json:"engineThreads"`
	EngineHash    *int `json:"engineHash"`

	Names *[]string `json:"names"`

	AutoAnalyse    *bool   `json:"autoAnalyse"`
	AnalysisPreset *string `json:"analysisPreset"`

	Contact *string `json:"contact"`

	CheckUpdates *bool `json:"checkUpdates"`
}

var (
	Themes  = []string{"system", "light", "dark"}
	Motions = []string{"expressive", "calm", "off"}
)

// The engine's hash may be set from MinHash to MaxHash MB.
const (
	MinHash     = 16
	MaxHash     = 2048
	DefaultHash = 256
)

// A language is a code such as en, de or pt-BR. Which ones exist is the UI's business (web.Languages): the store
// only keeps the code, and the server refuses one it has no words for.
var langCode = regexp.MustCompile(`^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$`)

// ValidLang reports whether code is a language code: two or three lowercase letters, then at most one region or
// script subtag ("en", "fil", "pt-BR"). It is the one rule for the app's language and a study's (CheckStudyMeta),
// and web/views/studykit.js repeats it for the picker's field.
func ValidLang(code string) bool { return langCode.MatchString(code) }

func threadsOK(n int) bool { return n >= 0 && n <= runtime.NumCPU() }
func hashOK(n int) bool    { return n >= MinHash && n <= MaxHash }

// DefaultSettings are used for anything config.json doesn't set, so a
// config.json from an older version gains the new settings' defaults.
func DefaultSettings() Settings {
	return Settings{Theme: "system", Motion: "expressive", Lang: "en", Coords: true, LegalDots: true, AutoQueen: false, EngineHash: DefaultHash, Names: []string{},
		AutoAnalyse: true, AnalysisPreset: analysis.DefaultPreset, CheckUpdates: true}
}

// At most MaxNames names, each at most MaxNameLen characters.
const (
	MaxNames   = 20
	MaxNameLen = 100
)

// cleanNames trims each name and drops the empty ones and repeats (any case), keeping the order; ok is false when
// there are too many or one is too long.
func cleanNames(in []string) (out []string, ok bool) {
	out = []string{}
	seen := map[string]bool{}
	for _, n := range in {
		n = strings.TrimSpace(n)
		k := strings.ToLower(n)
		if n == "" || seen[k] {
			continue
		}
		if utf8.RuneCountInString(n) > MaxNameLen {
			return out, false
		}
		seen[k] = true
		out = append(out, n)
	}
	return out, len(out) <= MaxNames
}

const configFile = "config.json"

func (s *Store) loadSettings() error {
	set := DefaultSettings()
	if _, err := readJSON(s.path(configFile), &set); err != nil {
		return err
	}
	// A value edited by hand to something unknown falls back to its default.
	def := DefaultSettings()
	if !slices.Contains(Themes, set.Theme) {
		set.Theme = def.Theme
	}
	if !slices.Contains(Motions, set.Motion) {
		set.Motion = def.Motion
	}
	if !ValidLang(set.Lang) {
		set.Lang = def.Lang
	}
	if !threadsOK(set.EngineThreads) { // also a config.json copied from a computer with more cores
		set.EngineThreads = def.EngineThreads
	}
	if !hashOK(set.EngineHash) {
		set.EngineHash = def.EngineHash
	}
	if names, ok := cleanNames(set.Names); ok {
		set.Names = names
	} else {
		set.Names = def.Names
	}
	if !slices.Contains(analysis.PresetNames, set.AnalysisPreset) {
		set.AnalysisPreset = def.AnalysisPreset
	}
	if !useragent.ContactOK(set.Contact) {
		set.Contact = def.Contact
	}
	s.settings = set
	return nil
}

// Settings returns the current settings.
func (s *Store) Settings() Settings {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.settings
}

// Why a setting is refused: the server capitalises them.
var (
	errTheme   = msg.New("server.store.theme", "the theme must be system, light or dark.")
	errMotion  = msg.New("server.store.motion", "motion must be expressive, calm or off.")
	errLang    = msg.New("server.store.lang", "the language must be a code such as en or de.")
	errThreads = msg.New("server.store.threads", "the engine's threads must be 0 (automatic) or 1 to {max}.")
	errHash    = msg.New("server.store.hash", "the engine's hash must be {min} to {max} MB.")
	errNames   = msg.New("server.store.names", "give at most {max} names, each at most {len} characters.")
	errPreset  = msg.New("server.store.preset", "the analysis depth must be quick, standard or deep.")
	errContact = msg.New("server.store.contact", "the contact must be one email address, such as you@example.com, or nothing.")
)

// UpdateSettings checks and applies p, saves config.json and returns the
// settings as they now are.
func (s *Store) UpdateSettings(p SettingsPatch) (Settings, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	next := s.settings
	if p.Theme != nil {
		if !slices.Contains(Themes, *p.Theme) {
			return s.settings, invalid(errTheme)
		}
		next.Theme = *p.Theme
	}
	if p.Motion != nil {
		if !slices.Contains(Motions, *p.Motion) {
			return s.settings, invalid(errMotion)
		}
		next.Motion = *p.Motion
	}
	if p.Lang != nil {
		if !ValidLang(*p.Lang) {
			return s.settings, invalid(errLang)
		}
		next.Lang = *p.Lang
	}
	setBool(&next.Coords, p.Coords)
	setBool(&next.LegalDots, p.LegalDots)
	setBool(&next.AutoQueen, p.AutoQueen)
	if p.EngineThreads != nil {
		if !threadsOK(*p.EngineThreads) {
			return s.settings, invalid(errThreads, "max", runtime.NumCPU())
		}
		next.EngineThreads = *p.EngineThreads
	}
	if p.EngineHash != nil {
		if !hashOK(*p.EngineHash) {
			return s.settings, invalid(errHash, "min", MinHash, "max", MaxHash)
		}
		next.EngineHash = *p.EngineHash
	}
	if p.Names != nil {
		names, ok := cleanNames(*p.Names)
		if !ok {
			return s.settings, invalid(errNames, "max", MaxNames, "len", MaxNameLen)
		}
		next.Names = names
	}
	setBool(&next.AutoAnalyse, p.AutoAnalyse)
	if p.AnalysisPreset != nil {
		if !slices.Contains(analysis.PresetNames, *p.AnalysisPreset) {
			return s.settings, invalid(errPreset)
		}
		next.AnalysisPreset = *p.AnalysisPreset
	}
	if p.Contact != nil {
		c := strings.TrimSpace(*p.Contact)
		if !useragent.ContactOK(c) {
			return s.settings, invalid(errContact)
		}
		next.Contact = c
	}
	setBool(&next.CheckUpdates, p.CheckUpdates)
	if err := writeJSON(s.path(configFile), next); err != nil {
		return s.settings, err
	}
	s.settings = next
	return next, nil
}

func setBool(dst *bool, v *bool) {
	if v != nil {
		*dst = *v
	}
}
