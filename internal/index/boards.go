package index

import "ericscastle/internal/pgn"

// BoardsMost is how many positions each gallery shows.
const BoardsMost = 12

// boards are the positions Progress's galleries draw, newest first: the player's Brilliant moves (the position after
// each) and the mates they gave (the final position). They are the only thing Progress reads game files for: a
// dozen or two, replayed for their positions.
func (x *Index) boards(games []*pgame) (brill, mates []BoardRef) {
	brill, mates = []BoardRef{}, []BoardRef{}
	type want struct {
		g    *pgame
		ply  int
		mate bool
	}
	var wants []want
	nb, nm := 0, 0
	for i := len(games) - 1; i >= 0 && (nb < BoardsMost || nm < BoardsMost); i-- {
		g := games[i]
		for j := len(g.me.Brilliant) - 1; j >= 0 && nb < BoardsMost; j-- {
			wants = append(wants, want{g, g.me.Brilliant[j], false})
			nb++
		}
		if nm < BoardsMost && g.res > 0 && g.f.Mate != "" {
			wants = append(wants, want{g, g.r.Plies, true})
			nm++
		}
	}
	read := map[string]*pgn.Game{}
	for _, w := range wants {
		id := w.g.r.ID
		pg, seen := read[id]
		if !seen {
			if b, err := x.st.ReadGame(id); err == nil {
				if all, _ := pgn.Parse(string(b)); len(all) > 0 {
					pg = all[0]
				}
			}
			read[id] = pg
		}
		if pg == nil || w.ply < 1 || w.ply > len(pg.Plies) {
			continue
		}
		pl := pg.Plies[w.ply-1]
		ref := BoardRef{ID: id, Day: w.g.day, Ply: w.ply, SAN: pl.SAN, UCI: pl.UCI, FEN: pl.FEN, Opp: w.g.opp, Colour: w.g.colour()}
		if w.mate {
			ref.Piece = w.g.f.Mate
			mates = append(mates, ref)
		} else {
			brill = append(brill, ref)
		}
	}
	return brill, mates
}
