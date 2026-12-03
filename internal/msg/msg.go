// Package msg is the sentences Eric's Castle says to a person. Each has a key and an English template, so the
// server can say it in the user's language with the catalogs in web/i18n (docs/TRANSLATING.md). It imports
// nothing of ours, so every package can use it, pgn and the engine too.
//
//	var errIllegal = msg.New("server.pgn.illegal", "{move} isn't a legal move here")
//	…
//	return errIllegal.With("move", san)
//
// Define every Msg at package level, so the catalog test sees them all (All). {name} in a template is filled from
// With's name, value pairs; a value that is an error is said in the same language as the sentence around it.
package msg

import (
	"errors"
	"fmt"
	"maps"
	"regexp"
	"sync"
)

// Msg is one sentence, or part of one, that a person reads.
type Msg struct{ key, text string }

var (
	mu  sync.Mutex
	all = map[string]string{}
)

// New defines a sentence: its key (server.<area>.<name>) and its English template. Defining a key twice with
// different words panics, so two sentences can't share a translation by mistake.
func New(key, text string) Msg {
	mu.Lock()
	defer mu.Unlock()
	if old, ok := all[key]; ok && old != text {
		panic("msg: " + key + " is defined twice, with different words")
	}
	all[key] = text
	return Msg{key, text}
}

// All returns every sentence defined so far, key → English template.
func All() map[string]string {
	mu.Lock()
	defer mu.Unlock()
	return maps.Clone(all)
}

// Key is the sentence's key in the catalogs.
func (m Msg) Key() string { return m.key }

// With makes the sentence an error, filling its {name}s from name, value pairs.
func (m Msg) With(args ...any) *Error { return &Error{msg: m, args: args} }

// Wrap is With for an error that also wraps sentinel, so errors.Is(err, sentinel) holds (store.ErrInvalid, say).
func (m Msg) Wrap(sentinel error, args ...any) *Error {
	return &Error{msg: m, args: args, err: sentinel}
}

// In says the sentence in words without making an error (a page's heading, say).
func (m Msg) In(words Words, args ...any) string { return m.With(args...).In(words) }

// Error is a sentence as an error. Its Error() is English.
type Error struct {
	msg  Msg
	args []any
	err  error
}

func (e *Error) Error() string { return e.In(nil) }
func (e *Error) Unwrap() error { return e.err }

// Key is the key of the error's sentence.
func (e *Error) Key() string { return e.msg.key }

// Words looks a key up in one language's catalog. nil is English.
type Words func(key string) (string, bool)

var hole = regexp.MustCompile(`\{(\w+)\}`)

// In says the error in words: the translation of its sentence, or the English when words don't have it.
func (e *Error) In(words Words) string {
	text := e.msg.text
	if words != nil {
		if t, ok := words(e.msg.key); ok {
			text = t
		}
	}
	return hole.ReplaceAllStringFunc(text, func(h string) string {
		name := h[1 : len(h)-1]
		for i := 0; i+1 < len(e.args); i += 2 {
			if e.args[i] == name {
				return value(e.args[i+1], words)
			}
		}
		return h
	})
}

func value(v any, words Words) string {
	if err, ok := v.(error); ok {
		return Say(err, words)
	}
	return fmt.Sprint(v)
}

// Say says any error in words. An error that is (or only wraps) an *Error is translated; anything else, an
// operating system's error say, keeps its own words.
func Say(err error, words Words) string {
	if err == nil {
		return ""
	}
	var e *Error
	if errors.As(err, &e) && (err == error(e) || err.Error() == e.Error()) {
		return e.In(words)
	}
	return err.Error()
}
