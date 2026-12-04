package store

import (
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"

	"ericscastle/internal/analysis"
	"ericscastle/internal/msg"
)

// analysis/<id>.json is a game's engine analysis (analysis.Analysis), written by the analysis queue through the
// server. It belongs to its game: deleting the game moves it to the same trash folder.
const analysisDir = "analysis"

var errNoAnalysis = msg.New("server.store.noAnalysis", "Game {id} hasn't been analysed yet.")

func (s *Store) analysisPath(id string) string {
	return filepath.Join(s.root, analysisDir, id+".json")
}

// ReadAnalysis reads game id's analysis. It wraps ErrNotFound when there is none; a file that won't parse is set
// aside (<name>.broken-<time>) and counts as none, and so does one of another format version (left as it is).
func (s *Store) ReadAnalysis(id string) (*analysis.Analysis, error) {
	if err := checkID(id); err != nil {
		return nil, err
	}
	var a analysis.Analysis
	ok, err := readJSON(s.analysisPath(id), &a)
	if err != nil {
		return nil, err
	}
	if !ok || a.Version != analysis.Version {
		return nil, errNoAnalysis.Wrap(ErrNotFound, "id", id)
	}
	return &a, nil
}

// WriteAnalysis saves game id's analysis, replacing any before it. It wraps ErrNotFound when the game isn't in the
// library (deleted while it was being analysed), so no analysis outlives its game.
func (s *Store) WriteAnalysis(id string, a *analysis.Analysis) error {
	if err := checkID(id); err != nil {
		return err
	}
	b, err := json.MarshalIndent(a, "", " ")
	if err != nil {
		return err
	}
	s.gamesMu.Lock()
	defer s.gamesMu.Unlock()
	if _, err := os.Stat(s.gamePath(id)); errors.Is(err, fs.ErrNotExist) {
		return notFoundGame(id)
	}
	return writeAtomic(s.analysisPath(id), append(b, '\n'))
}

// StatAnalysis is game id's analysis file's size and time (ErrNotFound when there is none).
func (s *Store) StatAnalysis(id string) (GameFile, error) {
	if err := checkID(id); err != nil {
		return GameFile{}, err
	}
	info, err := os.Stat(s.analysisPath(id))
	if errors.Is(err, fs.ErrNotExist) {
		return GameFile{}, errNoAnalysis.Wrap(ErrNotFound, "id", id)
	}
	if err != nil {
		return GameFile{}, err
	}
	return GameFile{ID: id, Size: info.Size(), ModTime: info.ModTime()}, nil
}

// ListAnalyses lists analysis/*.json with their sizes and times, as ListGames does games.
func (s *Store) ListAnalyses() ([]GameFile, error) {
	entries, err := os.ReadDir(filepath.Join(s.root, analysisDir))
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	out := make([]GameFile, 0, len(entries))
	for _, e := range entries {
		id, ok := strings.CutSuffix(e.Name(), ".json")
		if !ok || !e.Type().IsRegular() || !ValidID(id) {
			continue
		}
		info, err := e.Info()
		if err != nil {
			continue
		}
		out = append(out, GameFile{ID: id, Size: info.Size(), ModTime: info.ModTime()})
	}
	return out, nil
}
