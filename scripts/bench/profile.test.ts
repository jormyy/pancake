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
// 150 picks. The 200 calls after the first all count, with no warm-up left out, and their median and 95th
// percentile must stay under 10 ms; a single call can still pass 10 ms when the machine pauses to collect garbage.
// The Edge job projects league after league in one process, so each timed call follows an untimed one on a league
// of another shape, with one draft year fewer, whose leftovers in the engine's shared buffers must not slow it.
// The first call in a fresh process runs the engine before V8 has compiled it: V8's optimizing compile of the two
// draw functions alone takes about 10 ms, so that call is reported and held only to a bound that catches a regression.
const FIRST_CALL_LIMIT_MS = 75
Deno.test('a league\'s pick slot projections after the first take under 10 ms at the median and 95th percentile', async () => {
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
  const result = summarize(samples)
  if (!result) throw Error('No timing samples')
  console.log(`pick slot projection ms: first ${first.toFixed(2)}, then median ${result.median.toFixed(2)} p95 ${result.p95.toFixed(2)} max ${result.max?.toFixed(2)}`)
  if (result.median >= 10 || result.p95 >= 10) throw Error(`Pick slot projection too slow after the first call: ${JSON.stringify(result)}`)
  if (first >= FIRST_CALL_LIMIT_MS) throw Error(`First pick slot projection too slow: ${first.toFixed(2)} ms`)
})
