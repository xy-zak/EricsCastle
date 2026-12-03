package store

import "slices"

// Settings are the app's settings, kept in config.json.
type Settings struct {
	Theme     string `json:"theme"`     // system, light or dark
	Motion    string `json:"motion"`    // expressive, calm or off
	Coords    bool   `json:"coords"`    // file and rank letters on the board
	LegalDots bool   `json:"legalDots"` // dots on the squares a picked-up piece can go to
	AutoQueen bool   `json:"autoQueen"` // promote to a queen without asking
}

// SettingsPatch changes some settings: nil fields stay as they are.
type SettingsPatch struct {
	Theme     *string `json:"theme"`
	Motion    *string `json:"motion"`
	Coords    *bool   `json:"coords"`
	LegalDots *bool   `json:"legalDots"`
	AutoQueen *bool   `json:"autoQueen"`
}

var (
	Themes  = []string{"system", "light", "dark"}
	Motions = []string{"expressive", "calm", "off"}
)

// DefaultSettings are used for anything config.json doesn't set, so a
// config.json from an older version gains the new settings' defaults.
func DefaultSettings() Settings {
	return Settings{Theme: "system", Motion: "expressive", Coords: true, LegalDots: true, AutoQueen: false}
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
