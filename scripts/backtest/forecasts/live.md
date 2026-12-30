# In-game matchup odds

The current worker beats the previous one during games on both held-out seasons whenever a provider or internal projection exists. With season averages alone the two are level: better in 2024–25 and slightly worse in 2025–26. It uses the same spread rule before and during games, scaled by the time left.

## Reproduce

Use Node 26, `npm ci` and a fresh `DATA` directory outside the checkout. Only the first two commands need network access. The first saves the plays from the same public ESPN summaries as the box scores. The remaining commands run offline, without a league account or database.

```sh
npm run backtest:pick-slots:collect -- "$DATA" --plays
node scripts/backtest/forecasts/sleeper-archive.mjs "$DATA"
npm run backtest:live-odds -- "$DATA" holdout "$REFERENCE" sleeper
npm run backtest:live-odds -- "$DATA" confirm "$REFERENCE" sleeper
```

`REFERENCE` and the projection sources work as in the [forecast audit](README.md#run-locally-or-on-an-isolated-runner). `fit` replays the development seasons.

The question is whether the first manager wins the **whole fantasy week**, not which NBA team wins a game. Use the [forecast audit's scoring rules](README.md#data-and-scoring): ties count as half, Brier measures squared probability error, log loss penalizes confident misses, and ECE measures the average prediction-to-win-rate gap in ten equal probability bins weighted by their counts. Lower is better. JSON includes counts, bin means, timings and paired weekly scores.

## What the replay knows

- **Real NBA data:** ESPN schedules, game clocks, wall-clock stamps, play participants and final player boxes. The collector saved 6,163 play logs for the five target seasons. The first 16 Monday–Sunday weeks per season supply matchup dates. No historical network delays, schedule revisions, injury bulletins, or live corrections are reconstructed.
- **Simulated decisions:** the [ten-team draft and roster replay](../pick-slots/README.md) supplies teams and weekly opponents. The saved lineup rule uses Monday's pre-tip estimates, prior positions and appearances in the last two team games. Starts stay attached to that player and scheduled game; an absence earns zero. The final label sums these same starts from completed boxes, not the draft simulator's scores. No real manager behavior or production accuracy is measured.
- **Live observations:** take the last scheduled tip each day (highest event ID breaks ties). Require a saved starter in that game. Sample the first three period ends and the first play at or past minute 42. Advance every game to the same wall time, stopping at the first later event, even if subsequent stamps run backward. Use only the earlier play prefix for live points, and the box once the game ends. Skip dates without complete timelines, observations after the Eastern date changes, and states before all games start or with a live game at or beyond regulation time.
- **Reconciliation:** compare each player's accumulated points, rebounds, assists, steals, blocks, turnovers, made threes, field goals made/attempted and free throws made/attempted with the final box. A missed heave marked as a team attempt does not cost the player a miss. Exclude any forecast with a disputed live starter; never infer a partial line from the final. In 2024–25, 774 of 777 games had usable timelines, 594 matched every player, and 8,727 forecasts failed the live-starter check. In 2025–26 those figures were 777 of 782, 570 and 9,946. This screen can affect which games are represented.
- **Forecasting:** both workers receive completed earlier scores, current live points and elapsed seconds, pre-day scoring history, the day's dated projections and their own morning forecast to freeze started estimates.

## Measurements

The spread and blend were chosen on pre-tip development forecasts, not on this replay. Timings are wall time per call on one Linux runner with Node 26.10.0, excluding data collection, setup, the morning forecast, database and network.

| Sample | Source | Forecasts | Brier before → after | Log loss before → after | ECE before → after | Median µs |
|---|---|---:|---:|---:|---:|---:|
| 2024–25 | Sleeper | 120,507 | .086752 → .081942 | .297295 → .257009 | 4.21% → 0.93% | 58 → 56 |
| 2024–25 | Sleeper, day before | 120,507 | .090967 → .085450 | .314070 → .267886 | 4.71% → 1.35% | 59 → 56 |
| 2024–25 | Four-week internal | 120,507 | .088561 → .084013 | .298988 → .264036 | 3.98% → 0.65% | 57 → 54 |
| 2024–25 | Season average | 120,507 | .083416 → .083162 | .262241 → .261585 | 0.91% → 0.47% | 56 → 54 |
| 2025–26 | Sleeper | 109,248 | .089470 → .085235 | .303781 → .267397 | 3.93% → 0.69% | 58 → 56 |
| 2025–26 | Sleeper, day before | 109,248 | .093513 → .088652 | .316640 → .277075 | 4.42% → 0.95% | 59 → 56 |
| 2025–26 | Four-week internal | 109,248 | .097932 → .092729 | .323343 → .286785 | 4.62% → 0.92% | 57 → 55 |
| 2025–26 | Season average | 109,248 | .092477 → .092578 | .286281 → .286735 | 0.48% → 0.80% | 57 → 55 |

With Sleeper projections, Brier improved in 16 of 16 weeks in 2024–25 and 15 of 16 in 2025–26. With season averages alone it improved in 10 and 6. Every checkpoint before the closing day improved for Sleeper and internal projections. **On the closing day Sleeper log loss is slightly worse**: .0334 to .0340 in 2024–25 and .0359 to .0361 in 2025–26, with Brier .01002 to .01012 and .01042 to .01038, and calibration error 0.2% to 0.3% and 0.3% to 0.5%. The other three sources improve that day in both seasons.

An earlier test multiplied only the live part of the spread by values from .75 to 4. The best value, 1.25, did not improve both held-out seasons, so live minutes keep the common rule.

Development uses 32 odd league seeds (1–63), holdout 100 even seeds (502–700) and confirmation 100 other even seeds (702–900). Forecasts share NBA games and weekly outcomes. Counts are not independent trials, and checkpoints cover different sets of games, especially near midnight. The results do not establish a gain for other scoring rules, provider mixes, automatic lineups or overtime.
