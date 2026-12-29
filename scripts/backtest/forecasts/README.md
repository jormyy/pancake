# Forecast audit

For probabilities **during games**, see the [timed NBA replay and held-out results](live.md). The matchup audit below observes teams before the day's games start.

## Run locally or on an isolated runner

Use Node 26, `npm ci` and an empty directory outside the checkout. Only collection needs the network. The audit runs the real model functions in memory. It needs no account, private league or database. The optional final argument is the **trusted source file** of a reference worker in a second checkout, with its adjacent shared modules intact. Omit it to score the current worker and reconstruct the unscaled normal probabilities instead of timing the old worker.

```sh
npm run backtest:pick-slots:collect -- "$DATA" --sleeper
npm run backtest:pick-slots -- "$DATA"
npm run backtest:forecasts -- "$DATA" fit "$REFERENCE"
npm run backtest:forecasts -- "$DATA" holdout "$REFERENCE"
npm run backtest:forecasts -- "$DATA" confirm "$REFERENCE"
npm run backtest:forecasts -- "$DATA" automatic "$REFERENCE"
```

Use the original worker at `supabase/functions/matchup-forecast/compute.ts` from before this change as `REFERENCE`. Fit, holdout, confirmation and automatic lineups are separate reports. Freeze the candidate before opening a new evaluation set. Timings are per-call wall time on one Linux runner, excluding data collection, database reads, replay setup and network. With a reference, calls alternate order and the audit requires identical projected point totals on every pair. Do not use an untrusted module as a reference.

## What generates predictions

- **Head to head.** `supabase/functions/matchup-forecast/compute.ts` chooses saved starts or optimizes unfilled automatic slots. It freezes estimates on tipoff and scales remaining live points and variance by time left. Sources are dated fresh projections, season averages before tip, recent games after tip, then zero. The last 30 eligible played games from this and the previous season supply sample variance with a five-game minimum. The worker flags missing inputs but uses zero for missing variance. `core/src/forecast/matchup.ts` combines remaining points with current scores and evaluates the normal score difference; zero variance gives a deterministic result. `components/MatchupForecastSummary.tsx` splits a tie equally and falls back to a share of projected totals if odds are absent. That display fallback is not a fitted probability.
- **Season and draft.** `core/src/picks/projectedSlots.ts` simulates remaining weeks, injuries, roster strength, future aging and rookies, taxi and waiver limits, ownership, swaps and draft order. The engine produces slot probabilities, expected positions and a unique displayed order. `supabase/functions/_shared/pickPredictionWork.ts` turns those probabilities into fractional thirds and a weighted trade price. A fixed slot overrides the projection. The older logistic `predictPickFinishes` in `supabase/functions/_shared/pickPredictions.ts` has no production callers; its value-weighting helper still runs. Trade and dynasty rankings are utility scores, not event probabilities.
- **Postseason.** `lib/playoff-projection.ts` seeds the current standings using `lib/scoring.ts`, marks unresolved ties, and uses the real bracket once available. Clinch notifications are rules, not predictions. There is no separate probability of qualification or winning the title. Track entrants and seeds against final standings, not Brier or log loss for invented probabilities.
- **Players.** `supabase/sql/functions/by-name/public/get_league_projection_rows.sql` and `supabase/sql/functions/by-name/private/public_projection_rows.sql` score daily and weekly inputs. Sleeper takes priority, with fallbacks for missing games. FantasyPros daily, weekly average and weekly total require compatible scoring. `supabase/functions/sync-projections/index.ts` averages played stat lines over up to four weeks; season averages are the last fallback. `lib/projections.ts` scores day-specific Sleeper stats, and the optimizer, comparison views and dynasty tools consume projections rather than fitting new probabilities. Scheduled game counts, scoring multipliers and actual draft order are deterministic transformations.

## Data and scoring

The [pick replay](../pick-slots/README.md) supplies ten-team simulated leagues over real ESPN boxes. The six October–April extracts contained 946, 1,231, 1,231, 1,232, 1,234 and 1,235 events respectively. They include the collector's season-type classifications, not a claim of complete NBA coverage. The shortened 2020–21 prior stops before May. Results are **not** observed manager decisions or live production accuracy.

- Fit on 20 odd-numbered leagues, 2021–22 through 2023–24 for matchups and players. For matchups, use 100 even-numbered leagues (2–200) in 2024–25 and 2025–26, then 100 different ones (202–400) in those same two seasons. The first group uses the worker's season fallback; confirmation supplies the equivalent dated `Season Avg` rows. The second group changes simulated managers, not the underlying NBA games. Pick horizons use all five target seasons, split by league.
- Set the week's saved lineups on Monday from prior positions, team, season production and appearance in one of the last two team games. Use the actual schedule as known; schedule changes are not reconstructed. No later player appearance may choose a start. An absent starter still occupies the slot and scores zero. Daily observations precede tipoff, include only earlier scores and history, and require a game day and a remaining start. A week without Monday boxes is omitted. For automatic lineups, another 20 leagues (402–440, even) choose starts each morning with the same roster and updated pre-tip averages. The audit checks those daily choices against the worker without disclosing them to earlier forecasts. The independent pick replay uses its existing daily manager rules, including simulated knowledge of who plays that day. Daily observations share outcomes, and leagues share NBA players: counts are not independent trials.
- Score one side per matchup, ties as half wins. Brier is mean squared probability error. For picks sum squared errors across all slots per pick; tier targets split a boundary slot between its thirds. Log loss uses natural logs with a probability floor of 1e-12. Calibration error (ECE) is the count-weighted gap between predicted and observed frequency in ten equal bins, pooled across classes for picks. The JSON includes binary bin counts, mean predictions and observed rates. Lower is better. Point estimates use mean absolute error (MAE), root mean square error (RMSE) and bias, not probability scores.

## Results

The old worker treated played-game spread as all remaining uncertainty. A single multiplier of three improved aggregate results but worsened final-day Brier (0.051772 to 0.052030). Reject that constant. On development games, minimizing log loss by remaining days over 1, 1.25, 1.5, 2, 2.5, 3 and 4 selected 4, 3, 3, 2.5, 2.5, 2 and 1.5 from opening to closing day. Only pre-tip season averages with measured variance in that horizon change. Provider estimates, games already underway, zero estimates and longer horizons keep their prior spread. No adjustment adds points or creates history.

| Matchup replay | Forecasts | Brier before → after | Log loss before → after | ECE before → after | Median / p95 µs before → after |
|---|---:|---:|---:|---:|---:|
| Holdout | 105,981 | .123751 → .117801 | .412645 → .362202 | 5.94% → .35% | 94 / 230 → 69 / 177 |
| Fresh leagues | 105,975 | .120050 → .115311 | .400142 → .356516 | 5.43% → .57% | 86 / 201 → 60 / 147 |
| Automatic | 21,197 | .120283 → .115465 | .402077 → .357480 | 5.50% → .73% | 235 / 508 → 194 / 424 |
| New NBA dates | 26,000 | .116481 → .113666 | .375988 → .353110 | 4.38% → 1.78% | 86 / 201 → 62 / 141 |

The extra time holdout came **after** freezing the model. To repeat it, extend only the 2027 box extract in a separate data directory through December 27, 2026 inclusive (478 events from October 20). Retain the same player metadata. Use `loadWorld(directory, 2027)` and `seasonInputs` for 2027, then `runLeague` for even IDs 442–640. In its weekly callback call `replayWeek` with `prepared: true`, `automatic: false` and `fit: false` only for the eight full weeks starting November 2 through December 21. No NBA games in that scoring period entered the earlier comparisons. All seven days improved on Brier and log loss, but fourth-day calibration error increased from 3.16% to 3.45%. No retuning on this sample.

Both seasons and all seven daily groups improved on all three probability measures in confirmation. In the first group, forecasts in the 80–90% bin averaged 85.3% versus 74.4% observed before, then 85.1% versus 85.1% observed. Bin membership changes. Team point MAE was unchanged at 113.56 in the first group. Automatic timing includes 203 additional calls without a remaining start, excluded from probability scoring. These are season-average results, not evidence for live progress, mixed providers or zero-history certainty.

| Other forecasts, first holdout | N | Brier | Log loss | ECE | Median µs |
|---|---:|---:|---:|---:|---:|
| Draft slot, 2,000 draws | 60,000 | .836920 | 2.034739 | .171% | 4,718 per snapshot |
| Draft slot, 1,000 draws | 60,000 | .837245 | 2.037803 | .094% | 2,508 per snapshot |
| Trade tier, 2,000 draws | 60,000 | .458705 | .906871 | .661% | Same simulation |
| Trade tier, 1,000 draws | 60,000 | .458920 | .907802 | .627% | Same simulation |
| Retired tier model, proxy inputs | 60,000 | .635086 | 1.296928 | 17.28% | 282 per snapshot |
| Points share if all odds were absent | 105,981 | .217357 | .628235 | 28.60% | .40 per matchup |

Keep 2,000 draws: less sampling saved time but worsened both proper scores in both groups. All eight existing slot-distance limits held. In this group mean absolute miss was 1.91 slots for the expected position and 2.09 for the unique displayed order. The retired model uses preseason player projections in place of unavailable historical trade prices. Points share is a counterfactual on the same estimated totals, not measured frequency or accuracy of missing-odds rows. Neither is a substitute for the current models.

Current standings correctly identified 80.33%, 86.25% and 91.42% of final playoff entrants after weeks 4, 8 and 12, with exact seeds at 25.08%, 32.42% and 43.00% (1,200 entries per checkpoint; median 20 µs per bracket). No change to seeding rules.

| Player prediction | N | MAE | RMSE | Median µs for arithmetic |
|---|---:|---:|---:|---:|
| Season average | 32,139 | 9.913 | 12.796 | 3.86 |
| Four-week internal | 32,139 | 10.141 | 13.098 | 3.58 |
| Last five within that window | 32,139 | 10.375 | 13.420 | 2.94 |
| Recent 30 | 32,139 | 10.032 | 12.830 | .36 on prepared fantasy points |
| Four weeks plus five season-average games | 32,139 | 9.899 | 12.777 | Requires both inputs |
| Pregame Sleeper | 1,507 | 10.318 | 13.393 | .58 on prepared stats |

Internal and season rows reconstruct stat rounding and scoring for played games with prior observations in the four-week window. A shorter history lost accuracy. Shrinkage helped slightly but needs both inputs and has no demonstrated cost saving. No player model changed. Sleeper is a different cohort: two October 2026 fixture weeks matched to 92 completed games by date, team and unique normalized name. Of 2,330 projections, 456 lacked a unique match and 367 were not pre-tip; 133 matched non-appearances scored zero. Do not compare this directly with the played-only rows. No timestamped FantasyPros archive or complete weekly pre-tip snapshot was available. The undated parser example cannot establish accuracy. No provider replacement, weekly blend change or unsupported accuracy claim follows from those gaps.
