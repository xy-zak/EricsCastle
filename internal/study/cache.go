package study

import (
	"slices"
)

// The shelf's cache: cache/studies.json keeps, for every study, what loading would otherwise parse the study's
// file to find: its chapters' summaries and the positions its chapters reach. A study is trusted when its file's
// size and modification time are what they were when the entry was made (as the library index trusts its games'
// files); otherwise it is parsed again. A missing, broken or older-version file is simply no cache: everything is
// parsed and the file written anew. The file is rebuilt, never merged, whenever the shelf changes (a study added,
// deleted or restored) and after a load that parsed anything: studies are few, and a rewrite is a pass over the
// index and one marshal.
//
// The positions' hashes must be the same in every process, so they are FNV-1a (hashKey), not hash/maphash with a
// seed per process.

const cacheName = "studies" // cache/studies.json

// cacheVersion is bumped when anything the file holds changes its meaning: ChapterInfo's fields, hashKey, or which
// positions a chapter reaches. A file of another version is thrown away.
const cacheVersion = 3 // 2: chapter names no longer keep a bare "<study>:" event; 3: each chapter's game

// fileStat is a study's file as the cache knows it: its size and its modification time (Unix nanoseconds).
type fileStat struct {
	Size  int64 `json:"size"`
	MTime int64 `json:"mtime"`
}

// cacheFile is cache/studies.json.
type cacheFile struct {
	Version int                    `json:"version"`
	Studies map[string]*cacheStudy `json:"studies"`
}

// cacheStudy is one study: its file's stat, its chapters, and its index entries (hash, chapter, path) stored by
// column, so a hit costs a number, a number and a path rather than a JSON object each.
type cacheStudy struct {
	fileStat
	Chapters []cachedChapter `json:"chapters"`
	Hashes   []uint64        `json:"hashes"`
	Hits     []uint32        `json:"hitChapters"` // the chapter of each hash
	Paths    []string        `json:"paths"`       // the first node there, as pgn.Tree.At reads it
}

// cachedChapter is a ChapterInfo with the chapter's own Lichess id and its game's place in the file, which
// ChapterInfo keeps to itself.
type cachedChapter struct {
	ChapterInfo
	Ref  string `json:"ref,omitempty"`
	Game int    `json:"game"`
}

// hashKey is the 64-bit FNV-1a hash of a position key: the same in every process, so the index can be saved. (It
// is hash/fnv's New64a, written out so it allocates nothing: it runs once per position of every study.)
func hashKey(key string) uint64 {
	h := uint64(14695981039346656037)
	for i := 0; i < len(key); i++ {
		h ^= uint64(key[i])
		h *= 1099511628211
	}
	return h
}

// statOf is study id's file as it is now, or false when it has none.
func (s *Shelf) statOf(id string) (fileStat, bool) {
	size, mod, err := s.st.StudyFileStat(id)
	if err != nil {
		return fileStat{}, false
	}
	return fileStat{Size: size, MTime: mod.UnixNano()}, true
}

// readCache is the cache file, or an empty one when there is none, it is broken, or it is of another version.
func (s *Shelf) readCache() cacheFile {
	var cf cacheFile
	if ok, err := s.st.ReadCache(cacheName, &cf); err != nil || !ok || cf.Version != cacheVersion || cf.Studies == nil {
		return cacheFile{Version: cacheVersion, Studies: map[string]*cacheStudy{}}
	}
	return cf
}

// parsed is the study as read, when the file is the one the entry was made from and the entry is whole; else nil.
func (c *cacheStudy) parsed(now fileStat) *parsed {
	if c.fileStat != now || len(c.Hashes) != len(c.Hits) || len(c.Hashes) != len(c.Paths) {
		return nil
	}
	p := &parsed{chapters: make([]ChapterInfo, len(c.Chapters)), hits: make([]rawHit, len(c.Hashes))}
	for i, ch := range c.Chapters {
		if ch.Number != i+1 { // chapters are numbered 1, 2, 3… in order
			return nil
		}
		p.chapters[i] = ch.ChapterInfo
		p.chapters[i].ref, p.chapters[i].game = ch.Ref, ch.Game
	}
	for i, h := range c.Hashes {
		if n := int(c.Hits[i]); n < 1 || n > len(c.Chapters) {
			return nil
		}
		p.hits[i] = rawHit{key: h, chapter: c.Hits[i], path: c.Paths[i]}
	}
	return p
}

// writeCache writes cache/studies.json from what is in memory: the studies whose file's stat is known (hasStat), their
// chapters, and their entries in the index. A failure is ignored: the cache can always be rebuilt, and a study added
// or deleted is not a failure because it couldn't be noted. The caller doesn't hold mu: the snapshot is taken under
// the read lock and the file written without it, and cacheMu makes the snapshots go to disk in the order they were
// taken, so a slow write never lets an older one overwrite a newer.
func (s *Shelf) writeCache() {
	s.cacheMu.Lock()
	defer s.cacheMu.Unlock()
	s.mu.RLock()
	cf := s.cacheSnapshot()
	s.mu.RUnlock()
	_ = s.st.WriteCache(cacheName, cf)
}

// cacheSnapshot is the cache file for what is in memory. The caller holds mu (read is enough); the result shares
// nothing with the shelf that a change could touch (an entry's chapters are never changed once made).
func (s *Shelf) cacheSnapshot() cacheFile {
	cf := cacheFile{Version: cacheVersion, Studies: make(map[string]*cacheStudy, len(s.byID))}
	by := make(map[*entry]*cacheStudy, len(s.byID))
	for id, e := range s.byID {
		if !e.hasStat {
			continue
		}
		cs := &cacheStudy{fileStat: e.stat, Chapters: make([]cachedChapter, len(e.chapters))}
		for i, ch := range e.chapters {
			cs.Chapters[i] = cachedChapter{ChapterInfo: ch, Ref: ch.ref, Game: ch.game}
		}
		cf.Studies[id], by[e] = cs, cs
	}
	for h, hits := range s.index {
		for _, x := range hits {
			if cs := by[x.e]; cs != nil {
				cs.Hashes = append(cs.Hashes, h)
				cs.Hits = append(cs.Hits, x.chapter)
				cs.Paths = append(cs.Paths, x.path)
			}
		}
	}
	for _, cs := range cf.Studies { // [] rather than null, for anyone who reads the file
		cs.Hashes, cs.Hits, cs.Paths = nonNil(cs.Hashes), nonNil(cs.Hits), nonNil(cs.Paths)
	}
	return cf
}

func nonNil[T any](s []T) []T {
	if s == nil {
		return []T{}
	}
	return slices.Clip(s)
}
