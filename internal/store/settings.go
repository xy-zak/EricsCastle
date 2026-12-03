package store

import (
	"runtime"
	"slices"
)

// Settings are the app's settings, kept in config.json.
type Settings struct {
	Theme     string `json:"theme"`     // system, light or dark
	Motion    string `json:"motion"`    // expressive, calm or off
	Coords    bool   `json:"coords"`    // file and rank letters on the board
	LegalDots bool   `json:"legalDots"` // dots on the squares a picked-up piece can go to
	AutoQueen bool   `json:"autoQueen"` // promote to a queen without asking
	// The engine: threads for both processes (0 = automatic: all cores but one) and the work engine's hash in MB.
	EngineThreads int `json:"engineThreads"`
	EngineHash    int `json:"engineHash"`
}

// SettingsPatch changes some settings: nil fields stay as they are.
type SettingsPatch struct {
	Theme     *string `json:"theme"`
	Motion    *string `json:"motion"`
	Coords    *bool   `json:"coords"`
	LegalDots *bool   `json:"legalDots"`
	AutoQueen *bool   `json:"autoQueen"`

	EngineThreads *int `json:"engineThreads"`
	EngineHash    *int `json:"engineHash"`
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

func threadsOK(n int) bool { return n >= 0 && n <= runtime.NumCPU() }
func hashOK(n int) bool    { return n >= MinHash && n <= MaxHash }

// DefaultSettings are used for anything config.json doesn't set, so a
// config.json from an older version gains the new settings' defaults.
func DefaultSettings() Settings {
	return Settings{Theme: "system", Motion: "expressive", Coords: true, LegalDots: true, AutoQueen: false, EngineHash: DefaultHash}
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
	if !threadsOK(set.EngineThreads) { // also a config.json copied from a computer with more cores
		set.EngineThreads = def.EngineThreads
	}
	if !hashOK(set.EngineHash) {
		set.EngineHash = def.EngineHash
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

// UpdateSettings checks and applies p, saves config.json and returns the
// settings as they now are.
func (s *Store) UpdateSettings(p SettingsPatch) (Settings, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	next := s.settings
	if p.Theme != nil {
		if !slices.Contains(Themes, *p.Theme) {
			return s.settings, invalid("the theme must be system, light or dark.")
		}
		next.Theme = *p.Theme
	}
	if p.Motion != nil {
		if !slices.Contains(Motions, *p.Motion) {
			return s.settings, invalid("motion must be expressive, calm or off.")
		}
		next.Motion = *p.Motion
	}
	setBool(&next.Coords, p.Coords)
	setBool(&next.LegalDots, p.LegalDots)
	setBool(&next.AutoQueen, p.AutoQueen)
	if p.EngineThreads != nil {
		if !threadsOK(*p.EngineThreads) {
			return s.settings, invalid("the engine's threads must be 0 (automatic) or 1 to %d.", runtime.NumCPU())
		}
		next.EngineThreads = *p.EngineThreads
	}
	if p.EngineHash != nil {
		if !hashOK(*p.EngineHash) {
			return s.settings, invalid("the engine's hash must be %d to %d MB.", MinHash, MaxHash)
		}
		next.EngineHash = *p.EngineHash
	}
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
