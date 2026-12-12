# The Progress tab: fewer charts, grouped by kind

> **Done.** This was the plan, kept for history. The code as it is now is in [ARCHITECTURE.md](ARCHITECTURE.md); where the build differs from this plan is in [AS-BUILT.md](AS-BUILT.md#the-progress-tab-regrouped).

The Progress tab (`#/progress`) had eleven sections and about thirty panels, often two charts side by side, each at
half the page's width. This branch cuts the panels that say least, groups the rest into four parts by the kind of
question they answer, and gives every chart the page's full width.

## The rule: one chart a row

- A chart (anything drawn: a line, bars, a sunburst, a calendar, a flow) takes the full width of the page, alone in
  its row.
- Only small things share a row: number tiles (Conversion and Saves, Short of time / Lost on time / Won on time, the
  castling numbers) and short lists (Giant-killings beside Against you, the rival cards).
- A chart that is wrong stretched (the style radar) keeps its natural size, alone in its row, with its legend beside
  it rather than under it.
- On a phone everything is one column, as now.

## Four parts

Each part has a large heading and one line saying what is in it, plainly set apart from the sections inside it
(the sections keep their bar headings). A row of links under the filters jumps to each part.

| Part | Sections |
|---|---|
| 1. Where you stand | the career card (games, results, streaks, the rating cards); **Rating** |
| 2. When and whom you play | **When you play**; **Opponents** |
| 3. How you play | **Openings**; **How games are decided**; **Accuracy and errors**; **The clock**; **Style** |
| 4. Looking back | **Highlights**; **Then and now** |

## What goes

| Panel | Why |
|---|---|
| The tilt meter | Every row reads about ±0. Its one sentence ("after two losses in a row you score …") moves under "Into a session", when it says something. |
| Leaving the book | A bar chart of one number (the median move), from few analysed games. |
| How games end | Plain counts; time losses are in The clock, mates in Highlights. |
| How long games last | A plain histogram of game length. |
| Your labels, then and now | Then and now and Accuracy say it already. |
| The move you castle on | A histogram of trivia. The castling tiles (kingside, queenside, never) stay. |
| The engines | Mostly empty rows. "The strongest you've beaten" becomes a milestone. |

## What changes shape

- **Accuracy month by month**: one full-width chart with Whole game, Opening, Middlegame and Endgame as tabs (as the
  Rating chart's series are), not four small charts.
- **Mates by piece** (your mates and mated by) moves from Style and habits to Highlights, beside the mates you gave.
- **Style and habits** becomes **Style**: the radar, and the castling tiles.
- **Each opening**: the table shows the top 8, with a button for all of them (as Milestones does).

## What stays as it is

The rating journey with its eras, the year calendar, the hours, "Into a session", the sunburst, openings over time,
expected and actual, who you play, rivals, upsets, from move 20 to the end, finishing and fighting, what lost the
losses, where errors come, where the time goes, the panic curve, the radar, brilliant moves, mates you gave,
milestones, Then and now, and the year in review (its cards read their own numbers and are not changed).

## Server

The numbers only the cut panels used are removed from `/api/stats/progress` and their code from `internal/index`,
unless the year in review or another panel still reads them.
