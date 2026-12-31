# Work queue model

`WorkQueue.tla` models one dispatcher minute at a time: lease expiry, the stalled live-poll release, the running cap, claim order, the forecast-input slot gate, and the loop limit in `public.dispatch_work`. `extract.mjs` reads those rules from the SQL sources, so the model checks the code, not a copy of it.

Run the current-tree checks and unfenced control with `npm run check:formal:work-queue`, or add `-- --replays` to include all historical replays.

## Properties

| Invariant                | Meaning                                                                                                          |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| `LivePollFirst`          | A due live-poll is claimed in the same dispatch when a worker slot is free.                                      |
| `StalledLivePollRetries` | A live-poll invocation that never started or stopped renewing is claimed again within `StallBound` dispatches.   |
| `BackgroundKindsRun`     | No due kind except live-poll and matchup-forecasts goes unclaimed for more than `FairBound` dispatches in a row. |
| `NoItemRunsTwice`        | A lost invocation that wakes late cannot act on the retry of its item.                                           |

## Replays

Each historical run reads the claim rules at a past revision. Four runs must reproduce a violation; the control that puts forecast inputs before empty forecasts must pass. When the exact pre-fix commit is not on `main`, a replay reads the nearest `main` revision and sets `mutate` to the rules that commit had. The separate `unfenced-finish` control removes the lease-token fence and must fail `NoItemRunsTwice`.

Default runs skip the five historical `rev` replays but still check that each revision exists locally and is reachable from `origin/main` when that ref is present. A full-history checkout of `main` suffices; no pre-squash branch commits are needed. Pass `--replays` to run all five or `--run=<name>` to check just one run. CI includes all five on every push to `main` and on pull requests that edit `tools/formal/work-queue/`.

## Environment

The model keeps the adversary to what the queue promises to survive. Up to `MaxHolders` long workers hold slots. Live-poll and matchup-forecasts are due every minute. One burst of urgent edge and SQL work can arrive. Forecast inputs keep arriving. Matchup-forecasts has real work only after forecast inputs finish. Advisory-lock skips, the 2-second budget, the early end of a turn that a person's write waits on, and the degraded scheduler levels are outside the model.

## When the check fails

If the current run fails a property, the message names the rule to restore. Before running the model, the checker compares the six SQL paths in `coverage.json` and their exact contents with `filesSha256`. It hashes the sorted paths, each followed by a NUL, the file’s SHA-256 hex digest and a newline. A missing file, renamed path or changed byte fails the check.

1. Restore unintended changes. For an intentional change, review the `files` list and confirm that `extract.mjs` and `WorkQueue.tla` still describe the claim rules. Update them as needed.
2. Run `npm run check:formal:work-queue -- --record-files` on its own to record the reviewed fingerprint. This does not run the model.
3. Inspect the `coverage.json` diff and run `npm run check:formal:work-queue -- --replays` before committing it with the change.
