# In-game matchup odds

**Keep the current worker.** On 229,497 held-out forecasts, widening the uncertainty for games in progress made calibration worse in both NBA seasons. It also raised Brier error in 2024–25. No model, scoring or runtime change follows from this replay.

## Reproduce

Use Node 26, `npm ci` and a fresh `DATA` directory outside the checkout. Only the first command needs network access. It saves the plays from the same public ESPN summaries as the box scores. The remaining commands run offline, without a league account or database.

```sh
npm run backtest:pick-slots:collect -- "$DATA" --plays
npm run backtest:live-odds -- "$DATA" fit
npm run backtest:live-odds -- "$DATA" holdout 1.25
npm run backtest:live-odds -- "$DATA" confirm 1.25
```

The question is whether the first manager wins the **whole fantasy week**, not which NBA team wins a game. Use the [forecast audit's scoring rules](README.md#data-and-scoring): ties count as half, Brier measures squared probability error, log loss penalizes confident misses, and ECE measures the average prediction-to-win-rate gap in ten equal probability bins weighted by their counts. Lower is better. JSON includes counts, bin means, timings and paired weekly scores.

## What the replay knows

- **Real NBA data:** ESPN schedules, game clocks, wall-clock stamps, play participants and final player boxes. The collector saved 6,163 play logs for the five target seasons. The first 16 Monday–Sunday weeks per season supply matchup dates. No historical network delays, schedule revisions, injury bulletins, live corrections or provider projections are reconstructed.
- **Simulated decisions:** the [ten-team draft and roster replay](../pick-slots/README.md) supplies teams and weekly opponents. The saved lineup rule uses Monday's pre-tip estimates, prior positions and appearances in the last two team games. Starts stay attached to that player and scheduled game; an absence earns zero. The final label sums these same starts from completed boxes, not the draft simulator's scores. No real manager behavior or production accuracy is measured.
- **Live observations:** take the last scheduled tip each day (highest event ID breaks ties). Require a saved starter in that game. Sample the first three period ends and the first play at or past minute 42. Advance every game to the same wall time, stopping at the first later event, even if subsequent stamps run backward. Use only the earlier play prefix for live points, and the box once the game ends. Skip dates without complete timelines, observations after the Eastern date changes, and states before all games start or with a live game at or beyond regulation time.
- **Reconciliation:** compare each player's accumulated points, rebounds, assists, steals, blocks, turnovers, made threes, field goals made/attempted and free throws made/attempted with the final box. A missed heave marked as a team attempt does not cost the player a miss. Exclude any forecast with a disputed live starter; never infer a partial line from the final. In 2024–25, 774 of 777 games had usable timelines, 594 matched every player, and 8,727 forecasts failed the live-starter check. In 2025–26 those figures were 777 of 782, 570 and 9,946. This screen can affect which games are represented.
- **Forecasting:** the actual `computeForecast` worker receives completed earlier scores, current live points and elapsed seconds, pre-day scoring history, dated `Season Avg` projections and its own morning forecast to freeze started estimates. Later starts retain their existing variance adjustment. The experiment rescales only the live contribution to total variance and passes the unchanged projected margin through the production probability function. The unadjusted reconstruction must match each worker probability exactly.

## Decision and measurements

Minimize development log loss across multipliers 0.75, 1, 1.25, 1.5, 2, 2.5, 3 and 4. Freeze one value before evaluating either later season. Require lower Brier, log loss and ECE in both, then no increase in median or 95th-percentile worker time. The 1.25 multiplier failed accuracy, so it stayed a diagnostic calculation, not a replacement worker to benchmark. The timings below are current worker wall time per call on one Linux runner with Node 26.10.0, excluding data collection, setup, the morning forecast, rescoring, database and network.

| Sample | Forecasts | Brier current → ×1.25 | Log loss current → ×1.25 | ECE current → ×1.25 | Current median / p95 µs |
|---|---:|---:|---:|---:|---:|
| Development, 2021–22 through 2023–24 | 109,350 | .083184 → .083179 | .260080 → .260064 | .5896% → .6268% | 62.8 / 119.9 |
| Holdout, 2024–25 | 120,614 | .082800 → .082804 | .260895 → .260887 | 1.1474% → 1.2108% | 57.3 / 112.2 |
| Confirmation, 2025–26 | 108,883 | .093245 → .093228 | .288226 → .288128 | .4290% → .4798% | 57.6 / 113.8 |

| Current worker | 2024–25 N | Brier / log loss / ECE | 2025–26 N | Brier / log loss / ECE |
|---|---:|---:|---:|---:|
| End of first | 38,140 | .088273 / .278098 / 1.0064% | 36,305 | .103613 / .319467 / .4075% |
| Halftime | 39,665 | .087707 / .276000 / 1.2893% | 33,055 | .094222 / .291614 / .5015% |
| End of third | 27,035 | .079641 / .251241 / 1.2555% | 24,328 | .089255 / .275952 / .8544% |
| About six minutes left | 15,774 | .062638 / .197862 / 1.0170% | 15,195 | .072736 / .225864 / .7987% |

For example, the current 80–90% group averaged 85.18% predicted versus 86.68% won in the holdout and 85.19% versus 85.14% in confirmation. The adjustment lowered ECE in only 6 of 16 holdout weeks and 5 of 16 confirmation weeks. It helped on the closing day in both samples, but no closing-day rule was chosen before evaluation. Do not select one on these results.

Development uses 32 odd league seeds (1–63), holdout 100 even seeds (502–700) and confirmation 100 other even seeds (702–900). The later seasons were held out of the **live** sweep, not new to the earlier pre-tip audit. Forecasts share NBA games and weekly outcomes. Counts are not independent trials, and checkpoints cover different sets of games, especially near midnight. The results do not establish a gain for other scoring rules, provider mixes, automatic lineups or overtime.
