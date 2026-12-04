package syncer

import (
	"context"
	"errors"
	"fmt"
	"time"

	"ericscastle/internal/chesscom"
	"ericscastle/internal/lichess"
	"ericscastle/internal/store"
)

// lichess streams the player's games since their cursor. The cursor (and the count of games added) is saved every
// saveEvery games and once more however the stream ends, so a sync stopped by an error, a cancel or the app closing
// goes on from there next time.
func (r *run) lichess(ctx context.Context) error {
	cl := r.m.opt.Clients.Lichess(r.waiting)
	prof, err := cl.User(ctx, r.p.Name)
	if err != nil {
		return r.siteError(ctx, err, false)
	}
	if err := r.refresh(func(p *store.Player) { setLichess(p, prof) }); err != nil {
		return err
	}
	var since int64
	if r.p.Cursor > 0 {
		since = r.p.Cursor + 1 // Since is inclusive: the game at the cursor has been handled
	}
	cursor, saved, n := r.p.Cursor, len(r.added), 0 // (a resumed sync's games before its pause are saved)
	save := func() error {
		if cursor == r.p.Cursor && saved == len(r.added) {
			return nil
		}
		p, err := r.m.opt.Store.UpdatePlayer(r.p.Site, r.p.Name, func(p *store.Player) {
			p.Cursor = max(p.Cursor, cursor)
			p.Games += len(r.added) - saved
		})
		if err != nil {
			return err
		}
		r.p, saved = p, len(r.added)
		return nil
	}
	err = cl.Games(ctx, r.p.Name, lichess.GamesOptions{Since: since}, func(g lichess.Synced) error {
		if err := ctx.Err(); err != nil {
			return err
		}
		t := time.UnixMilli(g.CreatedAt).UTC()
		if g.Skip != "" {
			r.progress(&r.st.Skipped, t)
		} else if err := r.add("li-"+g.ID, g.PGN, t); err != nil {
			return err
		}
		cursor = max(cursor, g.CreatedAt)
		if n++; n%saveEvery == 0 {
			return save()
		}
		return nil
	})
	if serr := save(); err == nil && ctx.Err() == nil {
		err = serr
	}
	if err != nil {
		return r.siteError(ctx, err, prof.Closed)
	}
	return nil
}

// chesscom fetches the player's months from the last one fetched in full, a month at a time, and saves each month
// (and the count of games added) as it's finished.
func (r *run) chesscom(ctx context.Context) error {
	cl := r.m.opt.Clients.ChessCom(r.waiting)
	prof, err := cl.Profile(ctx, r.p.Name)
	if err != nil {
		return r.siteError(ctx, err, false)
	}
	if err := r.refresh(func(p *store.Player) { setChessCom(p, prof) }); err != nil {
		return err
	}
	months, err := cl.Archives(ctx, r.p.Name)
	if err != nil {
		return r.siteError(ctx, err, prof.Closed)
	}
	last, _ := parseMonth(r.p.Month) // the zero Month (never synced) for none, or one edited by hand into nonsense
	todo := chesscom.ToFetch(months, last)
	r.update(func(st *State) { st.Months = [2]int{0, len(todo)} })
	events := map[string]string{} // a tournament's or match's name, asked for once a sync
	saved := len(r.added)
	for i, mo := range todo {
		r.update(func(st *State) { st.Month = formatMonth(mo) })
		games, err := cl.Games(ctx, r.p.Name, mo)
		if err != nil {
			return r.siteError(ctx, err, prof.Closed)
		}
		for _, g := range games {
			if err := ctx.Err(); err != nil {
				return err
			}
			if err := r.chesscomGame(ctx, cl, g, events); err != nil {
				return r.siteError(ctx, err, prof.Closed)
			}
		}
		p, err := r.m.opt.Store.UpdatePlayer(r.p.Site, r.p.Name, func(p *store.Player) {
			p.Month = formatMonth(mo)
			p.Games += len(r.added) - saved
		})
		if err != nil {
			return err
		}
		r.p, saved = p, len(r.added)
		r.update(func(st *State) { st.Months[0] = i + 1 })
	}
	return nil
}

// chesscomGame saves one game of a month, unless it's a variant (skipped) or in the library already (seen: its
// tournament isn't asked for again).
func (r *run) chesscomGame(ctx context.Context, cl ChessCom, g chesscom.Game, events map[string]string) error {
	t := time.Unix(g.EndTime, 0).UTC()
	id := chesscom.ID(g)
	switch chesscom.Variant(g) {
	case "", "Standard", "From Position":
	default:
		id = ""
	}
	if id == "" { // a variant, or no address to make an id from
		r.progress(&r.st.Skipped, t)
		return nil
	}
	if _, err := r.m.opt.Store.StatGame(id); err == nil {
		r.progress(&r.st.Seen, t)
		return nil
	}
	addr := g.Tournament + " " + g.Match
	event, ok := events[addr]
	if !ok && addr != " " {
		name, err := cl.EventName(ctx, g)
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if err == nil { // else the name is made from its address (chesscom.Event), as PGN does with ""
			event = name
		}
		events[addr] = event
	}
	return r.add(id, chesscom.PGN(g, r.p.Name, event), t)
}

func formatMonth(m chesscom.Month) string { return fmt.Sprintf("%04d-%02d", m.Year, m.Month) }

// parseMonth reads a Player's Month ("2026-11").
func parseMonth(s string) (chesscom.Month, error) {
	if s == "" {
		return chesscom.Month{}, nil
	}
	t, err := time.Parse("2006-01", s)
	if err != nil {
		return chesscom.Month{}, errors.New("syncer: not a month: " + s)
	}
	return chesscom.MonthOf(t), nil
}
