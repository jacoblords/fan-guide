# Gameday Stakes

Pick your college football team and see this week's games that matter to you: who to root
for, and why, from signals that can disagree. Lives at https://gamedaystakes.com. A sibling of [Title Paths](https://titlepaths.com),
which supplies the exact conference-race odds.

## How a game is scored

For your team X and a game A vs B, each signal gives a signed 0–5 star value (positive: root
for the home team), from [`score.js`](score.js):

| Signal | What it measures | Basis |
|---|---|---|
| Conference race | Your title-game odds if A wins vs if B wins | **Exact**, from Title Paths' published `exact` block |
| Rankings | Teams ranked just above you losing (and falling below you), or teams below you winning and passing you; heavier near the playoff lines (4 and 12 now; 8, 16, 24 from 2027) | Estimate |
| Résumé | Teams you beat (or lost to) winning, counting only teams that are ranked or in the top 30 of ESPN's Strength of Record (so fringe Top 25 teams count), and only when your own team is | Estimate |
| Conference reputation | Your league's non-conference results | Soft |
| Rivals | Your rivals losing (pain: their title odds, ranking, bowl hopes, losing to their own rival, losing as the favorite), and other games that dent their title odds | Heart |

The weighted signals add up to the pick. A game is a **Split** when strong signals point
different ways. A game's overall stars weigh the stakes by how uncertain the game is, plus a
little for spectacle (ranked teams, a close line, prime time); only three games a week get five. Your own game is always first, with no stars.
Weights default to `DEFAULT_WEIGHTS` and fans can adjust them on the page; rivals default to
[`rivals.json`](rivals.json) (by ESPN abbreviation) and fans can edit them. Both are kept in
the browser.

## Getting around

The header asks two things: **when** and **who**. *When* is a Regular Season | Bowls | Playoffs
switch, shown once the season reaches title weekend (Bowls once ESPN has placed a bowl's teams). *Who* is the team picker, whose first option is
**Everyone**. Every pair has an address, and Back walks through them:

| | Everyone | A team |
|---|---|---|
| Regular Season | `#around` (Around the country) | `#UTAH` |
| Bowls | `#bowls` | `#bowls/UTAH` |
| Playoffs | `#playoffs` | `#playoffs/UTAH` |

A team's page has a second side, **This week | Season** (`#UTAH/season`); see [A team's season](#a-teams-season).
Switching one keeps the other. A first visit lands on Everyone; a returning visitor gets the team
they picked last. Once the playoff starts, the site opens on Playoffs. Old addresses (`#playoff`,
`#title-weekend`, `#around/sec`) still work.

## Around the country

Every game of the week for no team in particular (`scoreNationalWeek()` in `score.js`): Everyone
in the Regular Season, filtered by one connected selector, All FBS | Top 25 | Conference ▾
(`#around/top25`, `#around/sec`), the same one the Bowls page uses. Team names link to that team's page, and Back returns.

A game's stakes are what it can change for the season: the title-game odds that change hands
across the conference races (**exact**, from Title Paths) and the chance the result carries a
ranked team across a playoff line (top 4 and 12 now; an **estimate** from the rankings model).
Interest is stakes times drama: before kickoff, how close the game is; under way, how close it is
now or how far the odds have swung, whichever is more; once final, how surprising the result
was, whatever the margin. So a coin flip outranks a mismatch with the same stakes, and an
underdog winning big outranks a coin flip landing.

The page shows live games first, then up to six must-watch games still to come, the rest ranked
(the quiet ones folded), and finals ranked by surprise and stakes (above the games still to come
once most of the week is played): the key results (three stars or more, up to six) as cards, the
rest as rows. Any one-line row, here or on a team's page, opens to its full card when tapped. Each card leads with its biggest stake in one sentence; **Why**
says who the two teams are (record, title-race odds, last result), then each stake's numbers.
Group of Five races don't have Title Paths odds yet, so their games rank on the playoff line and
drama alone.

## A team's season

`#UTAH/season`, for any FBS team, whether or not a fan can pick it: what it has done so far and
what's left, without leaving the site. A team a fan can pick has a **This week | Season** switch on
its page. Team names link wherever they appear outside a button: a team a fan can pick to its
page for the part of the season shown (its week, or its view of the bowls or the bracket), any
other team to its season page. On the season page itself, in the tale of the tape, the matchup
panel ("Season ›" under each team) and the line about your bowl or playoff game, names go
straight to the season page, which is what you'd want to see there. Looking a team up doesn't make it
the one this browser follows.

- **The header:** name, record, conference record and poll rank, its title-race odds from Title
  Paths (or that it clinched, is out, won or lost the title game), and where to read more: ESPN's
  team page and stats, r/CFB, a Reddit search for its own subreddits (a direct link would need a
  hand-kept list nobody here can check), and X.
- **Schedule and results:** every game, title game and bowl or playoff game included, on the
  site's usual rows: date, W or L, the opponent with the rank and record it had then, score or
  kickoff; under it what the game meant (or, still to come, the TV, the line and its odds). A
  regular-season row opens to the team's own card for that game, the one its week page shows. A
  postseason row links to its bowl or the bracket.
- **The rail:** home, away and neutral records, its record against the current Top 25, scoring,
  streak, SOR and FPI, its best win and worst loss (by the opponent's rank now, else its FPI);
  its poll rank week by week (the AP poll, then the CFP's once it starts, from `history`); and
  **key players**, ESPN's season passing, rushing and receiving leaders.

The leaders come from the scoreboard calls `fetch.py` already makes: a game not yet started
carries each team's season leaders (a finished one only that game's), so `leaders` in
`data.json` takes each team's from its next game, regular season or postseason, and a team whose
season is over keeps the last ones published.

## After the final: what a game meant

Before kickoff a card says what a game could do; once it's final, on every page and in any week,
it says what it did instead (`hindsight()` in `score.js`): the card's lead line, a row's second
line, and **What it meant** at the top of Why (the case made before kickoff follows, under
"Before kickoff"). From published numbers where there are any:

- **Title races:** the odds Title Paths recorded at the final ("put Wake Forest in the ACC title
  game", "Texas' SEC title-game odds went 62% → 46%").
- **The polls:** each team's real move, the last release before the game to the first after,
  from `history` (CFP once it's out, else AP); worth saying when a team entered or left the
  Top 25, crossed a playoff line or moved three places. None until the next poll is out, nor
  when the team played twice in between.
- **Upsets** (the winner under 40% before kickoff) and **unbeaten runs** kept or ended, for a team
  ranked going in or five games deep.
- **Since:** for a game before this week, a beaten team that's ranked now ("a win that has aged
  well") or a winner with a losing record now ("a loss that has aged badly").

Every card and row shows a finished or past game's teams as they were: the rank each carried
into it (the last poll before kickoff, CFP once it's out, else AP; today's when there's no poll
history) and the record the game left it with (`rankAt()` and `recordAt()` in `score.js`, used
by `cards.js`). A finished game's Why leaves out today's records and races (they'd read as the teams' then) and
the playoff-line estimate (its real move is above). A past week's win-probability charts load
the first time one of its games opens.

## Title weekend

Every conference championship on one page: the title games' week in the week selector, which
reads "Titles" there. On a team's page it's that team's title weekend; on Around the country,
everyone's. (`#title-weekend`, the old address, opens Around the country at that week.) It borrows Title Paths' title weekend page:
each game a poster in its two teams' colors (the first team takes its alternate color when the two
are too alike), kickoff, TV, the line, ESPN's win odds, live score and win-probability chart once
it starts, a crown and a champions row as games go final, and behind **Tale of the tape** the two
seasons side by side (records, scoring, wins over the Top 25, poll rank, SOR, FPI), the last five,
their regular-season meeting, common opponents and ESPN's season leaders. A matchup not set yet
shows the side that is known and, for Title Paths' leagues, who's still in the running.

What's this site's own is the question each game answers: **what it decides for the playoff
field.** `FanScore.bracket()` plays every combination of the title games (at most 2^10, each
weighted by its odds; live games at their live odds, finished ones as they ended), moves each
game's two teams the way the rankings model moves a winner and a loser, adds noise for the
committee's judgment, and builds the 12-team field each time: the five highest-ranked conference
champions, then the highest-ranked others, seeded by ranking, the top four with byes. From that:

- **The playoff field:** the bracket if every favorite wins (once title games finish, if the rest win; with all of them final, the projected field), each first-round game drawn feeding the bye seed it meets in the quarterfinal, the
  first four out, and the bubble: each team neither in nor out, its odds, and the title game its
  spot hangs on most.
- **Posters for the Power 4 and the Pac-12** (the leagues whose fans can pick a team here), in
  kickoff order with your team's game first, each with its stars and one sentence on what it
  decides ("Win and Texas Tech is in; a loss leaves it 15%", "Bubble: BYU is 57% if Texas Tech
  wins, 80% if Utah does") and the bubble teams it moves. The stakes are the playoff spots that
  change hands, plus half the byes; the same stakes rank title games on Around the country, whose
  **Why** shows each team's odds either way.
- **The Group of Five's title games** fold to a line each under the posters (kickoff or score,
  stars, what rides on it), each opening to its poster. They still count in the field: one of
  their champions takes the fifth automatic bid.
- **For your team:** its playoff and bye odds, and in each title game the side to root for and by
  how much; a team out of the picture gets its usual reasons instead (rivals, teams it played).
  Around the country shows the same page without it.

It's an estimate, like every ranking effect here: it knows the current poll, how a win or a loss
usually moves a team, and nothing about how the committee will weigh a title-game loss. A title
game whose teams aren't set yet doesn't count (its champion isn't known), and the page says so.

## The playoff

Once every title game is final (or the committee's seeds are out), the site lands on Playoffs: the
12-team bracket at `#playoffs`. Every week of the season, title weekend included, stays under
Regular Season. On screens 1280px and wider the bracket is a bowtie: the
Orange Bowl half on the left, the Sugar Bowl half on the right, and down the middle the Orange Bowl
semifinal, the title game (the biggest card) and the Sugar Bowl semifinal, standing out above and
below the halves. Narrower screens draw
it round by round, left to right: each first-round game (seeds 5-8 host 12-9) runs to the
bye seed it meets in the quarterfinals, and the halves (1/8/9 with 4/5/12, 2/7/10 with 3/6/11)
meet in the semifinals. Which semifinal bowl hosts which half changes every year and ESPN lists
both semifinals as TBD vs TBD until teams reach them, so `SEMI_BOWLS` in `score.js` takes it
from the CFP's bracket: **add each new season there in December** (2026: the 1/4 half in the Orange
Bowl, the 2/3 half in the Sugar Bowl). Without an entry the semifinals read "Semifinal" until a
team lands in one. The matchup below the bracket shows one game in full: when and where, each team's seed, record
and title, who the winner plays next, ESPN's odds and chart, and the tale of the tape. It starts on
your team's next game, or the next game to kick off; tapping a card swaps it in (and on a phone,
scrolls down to it). The pick is in the address, `#playoffs/peach` or `#playoffs/UTAH/at-byu`
(a bowl, `at-<host>` for a first-round game, or `championship`), so a link opens straight to it;
picking rewrites the address rather than adding to history, so Back leaves the page.

Under the last five, **Why <team> wins** is the homer's case for one side: cfb-kit's
[`ui/homer.js`](https://github.com/jacoblords/cfb-kit/blob/main/ui/homer.js) run on this page's
`data.json`. It shows the shortest chain of wins from that team to the other as a ladder, one
win a line (BYU beat ND, ND beat WIS, …, OSU beat IU), then up to six one-sided facts: common opponents, the
splits and rankings where it looks better, and the excuses for its losses. Every result is real;
which ones get quoted is not. It argues for your team when it's in the
game, else your pick (in Picks), else the underdog; the two-logo switch argues the other side.
The tape, the last five and the homer's case count the bowl and playoff games played before this
one too: `data.json`'s season games (and each team's `record`) stop at title weekend, so the page
adds `playoff.games` and `playoff.bowls`. The regular season's scoring still reads only the season.

**Your team is a lens, not a destination.** Its path through the bracket, the lines into every game
it plays or is projected to, is drawn in its color. Picking a team in Playoffs keeps you on the
bracket and re-centers it (`#playoffs/UTAH`); the team's regular season is a click on Regular Season. With no team picked the
bracket is just the bracket. A team in the field gets its seed and next game. A team that's out gets its bowl game, and tags in the
bracket mark its rivals (root against them) and its conference's teams.

`data.json` carries the playoff from title weekend on (`playoff`: the committee's seeds from ESPN's
"College Football Playoff Seedings" ranking, and the games from the postseason scoreboard with
ESPN's pre-game odds and, once under way, the win-probability chart; and the other bowl games once
both teams are placed), and its placed games go to
the live worker, so a game on now shows its chart and the ball in the matchup. The page also reads
the seedings and the scoreboard from ESPN itself every 30 seconds while it's open, so seeds appear
as ESPN posts them during the selection show rather than at the next half-hourly fetch. A seed not out yet is filled from the
title-weekend projection and marked.

**Filling in the bracket** is a two-way switch over it: **As it stands** (the default: only what's
happened) and **Picks** (yours). In Picks you tap a team on a card to advance it, even before its
opponent is decided (that pick shows no odds until it is; tap again to take it back; later picks
that no longer fit clear with it), or start from a preset: **Favorites** (every game left to the
favorite) or, with a team still alive picked, **<Team> wins out** (it wins every game it plays,
favorites the rest). A preset or Clear replaces your picks, with Undo until you pick by hand again.
Under the switch is your team's **run** through your picks: a stop for each opponent with the odds
of winning every game up to it (50% to win, 27% to win both, 15% to win this bracket), ending in
gold if you have it winning the title, or where you have it losing. Below it, the odds that every
pick still to play comes true ("1 in 340 that this exact bracket happens"; with games unpicked, the
picks so far). With no run to show (no team, one that's out, or its next game not picked), it's one
line: your champion's odds and the picks'. Picks are kept in the browser per season
(`rg.picks.<season>`), and **Copy link** puts them in the address (`?picks=` and one character per
game, the picked team's seed in base 36, `-` for none), which opens read-only as "Shared picks" with
"Make these mine". A pick a real result went against is marked on its card. Odds are ESPN's pre-game
ones once it has them, else [our estimate of them](#odds-espn-hasnt-posted); finished games keep the
real result.

**Odds of getting there**, under the matchup, lists each team still alive with its chance of reaching
the quarterfinals, semifinals and final and of winning the title. `FanScore.bracketReach()` works it
out exactly, round by round, over every opponent a team could meet, and your picks don't change it.
A pick's "to get here" in the matchup panel is the same number, and a matchup your picks set up gets
the chance those two teams meet there. All of these use pre-game odds, so a game under way moves
them only once it's final.

## The bowls

Every bowl outside the playoff at `#bowls`: live now first, then **Final** for the bowls that
finished today (or last night, until noon), then the days still to come, then the older results,
latest first, all by day in local time. A bowl still to come is a poster in its two teams' colors,
side by side on a steep slant like the bracket's cards (one team takes its alternate color when the
two are nearly the same),
with ranks, kickoff, TV and ESPN's odds on the favorite (rivals and league-mates tagged by name);
tapping it opens the playoff's matchup panel under its day. Once it kicks off it becomes the site's
game card (`CfbUI.card`), with the bowl's name where the stars go and no verdict or Why: the score,
the ball and the win-probability chart, and a **Matchup** button for the same panel.

**All bowls | Top 25 | Conference ▾**, one connected selector like the bracket's As it stands |
Picks; the last a dropdown of the leagues with a team in a bowl. Beside the schedule, a rail that stays in view as the days
scroll by: **Postseason**: each league's record in every bowl and
playoff game against another league, best first, with the games it has left (before the first
bowl, just how many it has). Six show and the rest fold under "+ N more"; tapping one filters to it
too. On a phone the rail sits above the schedule and the records are one sideways row.
With a team picked, a line under the title gives its bowl (opponent, bowl, kickoff, then the score)
or says it's in the playoff; its bowl opens first and is ringed. Live and final cards carry
pills for what they are to you: a rival ("Rival · BYU"), a team you played this season ("Utah beat
BYU 24-17", green or red), or else a league-mate ("Big 12"). The address carries all of it in any order after `#bowls`: a team, a filter
(`top25` or a league's slug), and an open bowl (its name, e.g. `#bowls/UTAH/sec/las-vegas-bowl`).

Bowls are live the same way as the playoff: `data.json` carries their pre-game odds, line, site
and win-probability charts, `live-ids.json` lists every placed bowl not over, and the page reads
ESPN's postseason scoreboard every 30 seconds while it's open.

## The page

One page, with detail on demand, for both the casual fan and the die-hard. It's laid out like
Title Paths' gameday on a fixed column grid (cards one column wide, radar groups two, up to four
columns): This week across the top, live games, your game beside the must-watch games, the radar
groups, and finals; one column on phones.

- **This week:** where your team stands in one sentence, who to pull for, and the biggest game
  you're not in (`headline()` in `score.js`).
- **Live now** (game days): games under way, ordered by `liveInterest()`, which multiplies a
  game's stars by how close and how late it is, plus upsets in progress and lead changes. At most
  one card pulses, and at most one low-rated game gets in (a late upset with a side to take).
- **Your game**, then **Must-watch**: up to five games of three stars or more, no more than two
  from any one signal, in kickoff order.
- **Also on your radar:** the rest, grouped by their strongest signal (title race, playoff
  ladder, rival watch, teams you've played, league pride) as collapsed one-line rows. Chalk (a
  ranked favorite against an unranked team) folds under "Show N chalk games"; an upset under way
  or finished brings it out, with its win-probability chart under the row. A big upset (the
  winner under 25% before kickoff) gets an amber edge and an "Upset" tag, on a row or a card.
  Tap a row to open its full card under it; tap again to fold it.
- **Final:** finished games and whether they went your way, with Title Paths' "Title odds" line
  (each team the result moved by a point or more, scrolling as a ticker when it's long), then
  "Vs other leagues" (your conference's record against other leagues) and "Est. rank" (your
  poll and SOR rank before and after). The rank line is estimated until the next poll and ESPN's
  SOR come out; then your own team's games show the real move and read "Rank", with "est." on
  whichever half is still waiting. Other teams' games keep the estimate, since a week's real
  move can't be split between the games in it.

A card shows the pick and its single strongest reason; **Why** opens a tug-of-war bar per signal
(colored by the team it pulls toward), the numbers behind each, and the win odds. "⇄ Split" marks
games whose strong signals disagree, with a sentence saying which wins. Rivals and weights live
behind the gear. `?demo=live` (or the footer's "Preview game day" button, shown only when running locally or with `?demo` in the address) makes up a Saturday around
the picked team: its game live and close, its top games under way or final, and a ranked
favorite trailing late to show a game climbing into Live now.

The look follows [Title Paths](https://titlepaths.com) so the two read as siblings: its fonts
(Barlow Condensed for headings, Inter for text), its colors, its stacked away-over-home team rows,
its ESPN / r/CFB / X links, and its in-game win-probability chart (drawn from ESPN's
play-by-play odds that `fetch.py` collects for games under way, as Title Paths' fetcher does).
The game cards' status line, team rows, chart and links are
[cfb-kit's shared UI](https://github.com/jacoblords/cfb-kit/tree/main/ui), which Title Paths
draws too: a git submodule at `vendor/cfb-kit`, pinned to a release tag. [`cards.js`](cards.js)
turns this site's games into its game model, and the page fills the card's slots (stars, the
verdict, Why). A
live game's re-scoring uses the chart's latest point; without one it estimates from the score.

## Calendar feeds

Each deploy writes `.ics` feeds a fan can subscribe to in Apple, Google or Outlook calendars
([`tools/calendar.js`](tools/calendar.js), from the `data.json` being deployed). The site can't read
a query string, so each feed is a file of its own under `cal/`:

| Feed | Path | What's in it |
|---|---|---|
| A team | `team/<ABBR>.ics` | Every game: regular season, title game, bowl or playoff (every FBS team) |
| Games that matter | `team/<ABBR>-watch.ics` | From this week on: the team's own game and every game this site rates three stars or more for it, with who to root for and why (teams a fan can pick; default weights and rivals, since a fan's own live in their browser). Then the postseason: its bowl or playoff game; while it's alive in the playoff, the games it plays if it keeps winning and the ones that decide who it would meet ("Its winner plays Utah in the Fiesta Bowl quarterfinal"); its rivals' bowls (root against) and its league's (root for) |
| A league | `conf/<slug>.ics` | Every regular-season game with one of its teams, its title game included (named and TBD until set) |
| A league's postseason | `conf/<slug>-bowls.ics` | Its teams' bowls and playoff games |
| Top 25 | `top25.ics`, `top25-bowls.ics` | Games with a ranked team, from this week on (ranks as they stand now); postseason games with one |
| The playoff | `playoff.ics` | All eleven games, by seed, sides not set yet as TBD |
| Bowl season | `bowls.ics` | The whole postseason |
| Must-watch | `must-watch.ics` | The national page's four-star games, this week and next |

League slugs are the page's (`big-12`, `sec`, `independents`). `cal/index.json` lists every feed
(`path`, `name`, `kind`, `team` or `conf`, and its counts of `events` and `upcoming` games). The header's calendar button follows who, never which games: the team picked (its games that
matter, its schedule, its league's season and bowls), or with Everyone the national feeds
(Must-watch, Top 25, the playoff, the bowls). A filter has its own **Subscribe** chip beside it,
named for what it shows: Around the country's (All FBS subscribes to Must-watch, Top 25, a
league), the Bowls page's (every bowl, the Top 25's, a league's) and the bracket's (the playoff).
Each offers Apple · Outlook (a `webcal://` link), Google (its add-by-URL page) and a link to copy.
A feed with no games left to play isn't offered (the watch feeds between seasons, a league's
regular season once it's over). The button reads `cal/index.json` and stays hidden without it,
as on a local copy (`node tools/calendar.js data.json rivals.json cal` writes one; `cal/` is ignored). 

An event's title leads with the teams, since a calendar's month view shows only its first 20-odd
characters: at most a short tag first (`CFP`, `CFP QF`, `CFP semi`, `CFP final`, `Big 12 title`),
then the stars or the bowl's name after (`CFP: Boise St at Texas`, `CFP QF: TBD vs Utah · Fiesta Bowl`,
`Texas Tech at Baylor ★★★★½`, `Minnesota vs UCF · Cactus Bowl`). Seeds, ranks and the full
name of the round or title game are in the description. A game whose kickoff isn't set is an
all-day event marked `(TBA)`; a final shows the score; each event links back to the page it came from. The
feeds ask to be refreshed hourly, but each calendar decides: Google re-reads a subscription every 8
to 24 hours, so a flexed kickoff or a newly placed playoff team can reach it a day late. Reminders
are the subscriber's setting (Google ignores the feed's own).

## Live updates

While the page is on screen it asks Title Paths' live-scores worker (`LIVE_URL`, a repository
variable the deploy passes to `fetch.py`, which puts it in `data.json`) for this week's games under
way every 30 seconds: score, clock and ESPN's win-probability chart, one shared ESPN call per game
per 30 seconds however many people watch. Every minute it re-reads `data.json` for new results and
odds. It redraws in place, keeping the team, week, open cards and scroll position. The worker must
list this site's origin in its `ORIGINS` and this site's `live-ids.json` in its `EXTRA_LIVE_IDS`
(Title Paths' `trigger/wrangler.toml`): the deploy publishes that list, every FBS game this week and
next that isn't over, and the worker only asks ESPN about listed games. Charts show the
game clock, both teams' odds and the score at any moment you hover (or drag a finger) over them.
The score comes from ESPN's scoring plays (`sc` in each chart, `[seconds, away, home]` at every
change), which `fetch.py` collects; the worker's replies may carry `sc` too. When a reply has none,
the page keeps the data file's track and shows no score past its last play once the score has
moved on.

## Odds ESPN hasn't posted

ESPN's odds cover the next two weeks and set playoff games. For anything else (a later week, a
bracket matchup that may happen) `estimate()` in `score.js` works out what ESPN would likely say. ESPN
has [published the ingredients](https://africa.espn.com/blog/statsinfo/post/_/id/122612/an-inside-look-at-college-fpi):
both teams' FPI, the site, days of rest, distance traveled and the type of game. The amounts are
fitted to its 2026 predictions, which carry the projected margin and that day's ratings:

| | Points |
|---|---|
| Each point of FPI between them | 1.054 in the regular season, 0.825 in bowls and the playoff |
| Playing at home | 1.88 |
| Each extra day since the last game | 0.1735, up to 17 days |
| Each 1,000 miles the other team traveled farther | 1.165 |

The margin becomes a chance on a bell curve about 13.7 points wide, slightly wider for a lopsided
game. The rest cap and the postseason's smaller FPI gap rest on one postseason (about 40 games).
`python3 tools/fit_espn.py` refits it all from ESPN; run it once a season. Stadium and
neutral-site locations are in `places.json`; a place missing there just leaves travel out.

## Data

[`fetch.py`](fetch.py) writes `data.json`: every game with an FBS team this season, the whole regular
season so the page can look ahead (ESPN scoreboard, one call a week), ESPN's matchup-predictor
odds for this week's and next week's games (later weeks use [our estimate](#odds-espn-hasnt-posted)), the CFP Top 25 (or the AP poll before it starts), FPI, Title Paths' conference odds, and every weekly AP, CFP
and SOR release so far (`history`; past weeks are carried over from the published file, so a
run only asks ESPN about the last two).
Conference championships are kept too (ESPN doesn't type them; the league is read from the game's
note): every one in `titles`, set or not, with its venue and ESPN's season leaders, and a set one
also in `games`, flagged `title` with its conference, so it counts in records and shows on every
page that week.
A game's win-probability chart is in `data.json` while its week is the current one. Past weeks'
charts are in `charts/<week>.json` (one file a week, `fetch.py --charts-from`, a separate deploy
step), so the file the page re-reads every minute stays small; the page fetches a week's file
when a reader opens that week. Each deploy carries the published files over and adds the week
that just ended from the previous `data.json`. A past week with no file yet is filled in from
ESPN once. If the published charts can't be read, the deploy stops rather than publish without them.

Visitors only read the static file. The fetcher identifies itself as `fan-guide (github actions; hourly-ish)`, the format ESPN accepts from Title Paths. [`.github/workflows/update.yml`](.github/workflows/update.yml)
runs the tests, fetches and deploys to GitHub Pages.

`tools/fixture_from_titlepaths.py` builds the same shape offline from Title Paths' published
`page-data.json` files plus one ESPN scoreboard; the `data.json` committed now is such a
fixture (week 12 of 2026, marked as test data on the page).

## Develop

```bash
git submodule update --init   # vendor/cfb-kit: the shared card and chart
node --test test/
python3 -m http.server 8765
```

To take a newer cfb-kit, check out its release tag in `vendor/cfb-kit` and commit the new pin in
its own PR, after reading its [changelog](https://github.com/jacoblords/cfb-kit/blob/main/CHANGELOG.md).
The deploy copies `vendor/cfb-kit/ui/cfb-ui.{js,css}` and `homer.js` into the site.

## Not done yet

- A committee model to replace the ranking and résumé heuristics, backtested against the CFP's weekly rankings.
- Lead-change counts for the live amplifier.
- The 2027 playoff format in the field model (it skips 2027 on until then).
- A real name and domain.

## Names, logos and data

Team names, logos and colors belong to their schools and conferences. They're shown here only to
say which team is which, and they aren't covered by anything in this repository. The site
isn't affiliated with or endorsed by the NCAA, ESPN, the CFP or any school or conference. The site
serves logos itself, so visitors' browsers never contact ESPN: the deploy fetches each team's and
conference's logo from ESPN once, at 120px (`fetch.py --logos-for`, using cfb-kit's
`py/cfb_logos.py`), writes it to `logos/<hash>.png`, and carries them all to the next deploy in
the published `logos/all.json`. None are stored in this repository. (Run locally without that
step, the page loads them from ESPN, as the committed test data names them.)
Schedules, scores, odds and rankings come from ESPN's public API.
