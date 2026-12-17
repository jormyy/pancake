# Projected pick slot backtest

Measures the projected pick slot engine (`core/src/picks/projectedSlots.ts`) against real NBA seasons.

1. `npm run backtest:pick-slots:collect -- /tmp/pick-slot-data` downloads every completed regular-season box score from 2020-21 through 2025-26, plus each player's birth date and NBA draft slot, into a folder outside the repository. It needs network access.
2. `npm run backtest:pick-slots -- /tmp/pick-slot-data` simulates 100 ten-team leagues under Pancake's rules over the 2021-22 to 2025-26 seasons. It runs the engine at weeks 0, 4, 8 and 12 of each season and compares every projected first-round slot with where that pick really landed. It runs on one core in a few minutes.

The second command prints, for this season and for one to four years out:

- the share of picks projected within one slot of the real slot;
- the average miss in slots;
- the share projected exactly;
- engine run times.

Each accuracy row has a hard limit: the figures the approved design measured on the same 100 held-out leagues (the even-numbered ones of 1 to 200). A row passes only when its share within one slot is at least the design's figure and its average miss is at most the design's figure. Each row also prints its standard error across leagues, for reading only: it widens no limit. The command exits 1 when any row misses its limit.

Every snapshot, and every roster call the simulated managers make, uses only what was known that day: box score lines from before it, and last season's lines for a player who has not appeared yet this season. A player counts as out of the NBA when he appeared neither this season so far nor last season, and as injured when he missed every game his team played in the past week, two or more. `backtest.test.mjs` replays a real slice of 2021 box scores and checks that a later debut, or the team a player debuts with, leaves an earlier snapshot unchanged.

The simulated leagues depend only on the box scores, not on the order `collect.mjs` happened to download them in, so two downloads give the same result.

Optional third and fourth arguments pick the first and last league, for example `npm run backtest:pick-slots -- /tmp/pick-slot-data 2 20` for a quick run. Only even-numbered leagues are measured; the odd-numbered ones are kept for fitting the engine's constants.
