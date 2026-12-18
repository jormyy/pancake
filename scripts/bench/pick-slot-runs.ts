// Runs the pick slot speed test in fresh processes, one after another, and holds 95% of all their timed calls under
// 10 ms. Each process is a whole `deno test` run of that one test, so its first call is cold as in the gate, and each
// run still fails on its own limits. A run's calls reach this check through PICK_SLOT_SAMPLES before the run checks
// its limits, so a failed run's calls count too.
import { summarize } from './profile.ts'

const POOLED_P95_LIMIT_MS = 10
const runs = Number(Deno.args[0] ?? 10)
if (!Number.isInteger(runs) || runs < 1) throw Error(`Runs must be a whole number above 0: ${Deno.args[0]}`)

const file = await Deno.makeTempFile({ prefix: 'pick-slot-samples-', suffix: '.jsonl' })
try {
  let failedRuns = 0
  for (let run = 1; run <= runs; run++) {
    const { code } = await new Deno.Command(Deno.execPath(), {
      args: ['test', '--no-lock', '--node-modules-dir=none', '-A', '--filter', 'pick slot projections', decodeURIComponent(new URL('./profile.test.ts', import.meta.url).pathname)],
      env: { PICK_SLOT_SAMPLES: file },
      stdout: 'inherit',
      stderr: 'inherit',
    }).output()
    if (code !== 0) failedRuns++
  }
  const recorded: { first: number; samples: number[] }[] = (await Deno.readTextFile(file)).split('\n').filter(Boolean).map(line => JSON.parse(line))
  const ms = (value: number | undefined) => value === undefined ? 'none' : value.toFixed(2)
  recorded.forEach(({ first, samples }, index) => {
    const one = summarize(samples)
    console.log(`run ${index + 1}: first ${ms(first)} ms, median ${ms(one?.median)}, p95 ${ms(one?.p95)}, max ${ms(one?.max)}, calls at or over 10 ms ${samples.filter(value => value >= POOLED_P95_LIMIT_MS).length} of ${samples.length}`)
  })
  const all = recorded.flatMap(({ samples }) => samples)
  const pooled = summarize(all)
  console.log(`${recorded.length} runs pooled: ${all.length} calls, median ${ms(pooled?.median)}, p95 ${ms(pooled?.p95)} (limit under ${POOLED_P95_LIMIT_MS}), max ${ms(pooled?.max)}, calls at or over 10 ms ${all.filter(value => value >= POOLED_P95_LIMIT_MS).length}`)
  const problems = [
    ...(recorded.length === runs ? [] : [`${runs} runs started but ${recorded.length} recorded their calls`]),
    ...(failedRuns ? [`${failedRuns} of ${runs} runs failed their own limits`] : []),
    ...(pooled && pooled.p95 < POOLED_P95_LIMIT_MS ? [] : [`95% of pooled calls are not under ${POOLED_P95_LIMIT_MS} ms`]),
  ]
  if (problems.length) {
    console.error(`FAIL: ${problems.join('; ')}`)
    Deno.exitCode = 1
  } else console.log(`PASS: every run met its own limits and 95% of ${all.length} pooled calls took under ${POOLED_P95_LIMIT_MS} ms`)
} finally {
  await Deno.remove(file)
}
