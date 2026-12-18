import { guardTarget, summarize } from './profile.ts'

Deno.test('target guards reject hosted, wrong-port, IPv6, and userinfo redirects before connecting', () => {
  for (const value of ['https://example.com:56321', 'http://127.0.0.1:54321', 'http://[::1]:56321', 'http://localhost@host.test:56321']) {
    let failed = false
    try { guardTarget(value, '56321') } catch { failed = true }
    if (!failed) throw Error(`Unsafe target accepted: ${value}`)
  }
  for (const value of ['http://127.0.0.1:56321','http://localhost:56321']) guardTarget(value, '56321')
  guardTarget('postgresql://postgres:local@127.0.0.1:56322/postgres', '56322')
})

Deno.test('summary retains cold outliers and uses nearest-rank p95', () => {
  const result = summarize([4,1,100,2,3])
  if (JSON.stringify(result) !== JSON.stringify({ median: 3,p95: 100,min: 1,max: 100,count: 5 })) throw Error('Outlier lost')
  if (summarize([]) !== null) throw Error('Empty samples must stay unknown')
})

Deno.test('only the published rankings selector permits an external POST', async () => {
  const {providerReadAllowed}=await import('./profile-handlers.ts')
  const form={method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:'view=POINT_5'}
  if (!providerReadAllowed(new Request('https://hashtagbasketball.com/fantasy-basketball-dynasty-rankings',form))) throw Error('Published selector rejected')
  for (const url of ['https://example.test/fantasy-basketball-dynasty-rankings','https://hashtagbasketball.com/account']) {
    if (providerReadAllowed(new Request(url,form))) throw Error('External write permitted')
  }
  if (providerReadAllowed(new Request('https://example.test',{headers:{authorization:'private'}}))) throw Error('Credential-bearing request permitted')
})

// The feature's speed target: a league's pick projection under 10 ms. The fixture is a real league in week 9 with
// 150 picks. The 200 calls after the first all count, with no warm-up left out. One run fails when their median
// reaches 10 ms or their 95th percentile reaches 15 ms; the 10 ms bound on 95% of calls holds across ten runs pooled,
// which `npm run bench:pick-slots` checks. A single run's slowest 5% follow its host: on a shared Linux machine,
// stretches of 5 to 9 calls ran 1.6 to 2.3 times slower with no compile or garbage collection during them, so a
// 10 ms bound on one run's 95th percentile failed about 1 run in 20 with no code change.
// The Edge job projects league after league in one process, so each timed call follows an untimed one on a league
// of another shape, with one draft year fewer, whose leftovers in the engine's shared buffers must not slow it.
// The first call in a fresh process runs the engine before V8 has compiled it: V8's optimizing compile of the two
// draw functions alone takes about 10 ms, so that call is reported and held only to a bound that catches a regression.
// With PICK_SLOT_SAMPLES naming a file, a run appends its first call and timed calls there as one JSON line, before
// its limits are checked, so the pooled check also counts a run that fails.
const MEDIAN_LIMIT_MS = 10
const RUN_P95_LIMIT_MS = 15
const FIRST_CALL_LIMIT_MS = 75
Deno.test('a league\'s pick slot projections after the first take under 10 ms at the median and 15 ms at the 95th percentile', async () => {
  const { projectPickSlots } = await import('../../core/src/picks/projectedSlots.ts')
  const snapshot = JSON.parse(await Deno.readTextFile(new URL('../../core/tests/fixtures/pick-slot-snapshot.json', import.meta.url)))
  const time = (seed: number) => {
    const started = performance.now()
    projectPickSlots(snapshot, { seed })
    return performance.now() - started
  }
  const first = time(0)
  const shorter = { ...snapshot, lastYear: snapshot.lastYear - 1, picks: snapshot.picks.filter((pick: { year: number }) => pick.year < snapshot.lastYear) }
  const samples: number[] = []
  for (let seed = 1; seed <= 200; seed++) {
    projectPickSlots(shorter, { seed })
    samples.push(time(seed))
  }
  const out = Deno.env.get('PICK_SLOT_SAMPLES')
  if (out) await Deno.writeTextFile(out, JSON.stringify({ first, samples }) + '\n', { append: true })
  const result = summarize(samples)
  if (!result) throw Error('No timing samples')
  console.log(`pick slot projection ms: first ${first.toFixed(2)}, then median ${result.median.toFixed(2)} p95 ${result.p95.toFixed(2)} max ${result.max?.toFixed(2)}`)
  if (result.median >= MEDIAN_LIMIT_MS || result.p95 >= RUN_P95_LIMIT_MS) throw Error(`Pick slot projection too slow after the first call: ${JSON.stringify(result)}`)
  if (first >= FIRST_CALL_LIMIT_MS) throw Error(`First pick slot projection too slow: ${first.toFixed(2)} ms`)
})
