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
// 150 picks. The 200 calls after the first all count, with no warm-up left out. On hosted CI and faster machines,
// one run fails when their median reaches 10 ms, their 95th percentile reaches 15 ms, or the cold first call reaches
// 75 ms; the 10 ms bound on 95% of calls holds across ten runs pooled, which `npm run bench:pick-slots` checks.
// Slow calls come in stretches, 5 to 9 consecutive calls at 1.6 to 2.3 times the median, so one or two stretches
// decide a single run's 95th percentile; pooling the calls of ten fresh processes measures the share of calls under
// 10 ms across runs instead.
// The Edge job projects league after league in one process, so each timed call follows an untimed one on a league
// of another shape, with one draft year fewer, whose leftovers in the engine's shared buffers must not slow it.
// The first call in a fresh process runs the engine before V8 has compiled it: V8's optimizing compile of the two
// draw functions alone takes about 10 ms, so that call is reported and held only to a bound that catches a regression.
// Slower or CPU-throttled Linux hosts (such as Fly Sprites under shared-host contention) run the unchanged engine
// more slowly without any code regression. To keep hosted CI on the exact 10/15/75 ms limits while letting slower
// machines pass, every second iteration times a fixed, independent CPU workload of comparable duration (~5 ms on
// hosted CI) and typed-array/branch profile before the untimed shorter-league call (so the untimed call re-warms
// projection buffers before the timed call). Scale factors are floored at 1 so fast hosts never loosen limits;
// the cold first call uses the 5% trimmed reference mean plus any excess reference p95 scheduler stall (absorbing
// both steady throttling and coarse CFS stalls without letting single pauses dominate), and p95 adds that same
// excess scheduler stall above 1.5x the scaled baseline rather than multiplying it.
// With PICK_SLOT_SAMPLES naming a file, a run appends its first call and timed calls there as one JSON line, before
// its limits are checked, so the pooled check also counts a run that fails.
const MEDIAN_LIMIT_MS = 10
const RUN_P95_LIMIT_MS = 15
const FIRST_CALL_LIMIT_MS = 75
const REF_ROUNDS = 10000
const REF_TABLE_SIZE = 65536
const REF_TRIE_SIZE = 16384
// Measured on hosted CI (5.48 ms at 4.98 ms projection; 5.6 ms covers typical 5.09 ms CI runners at 1.00x)
// and on a Linux Fly Sprite (~6.1 ms idle, ~13.0 ms under 50% CPU throttling).
const REF_BASELINE_MEDIAN_MS = 5.6

type ReferenceBuffers = { table: Float64Array; trie: Int32Array; workF: Float64Array; workI: Int32Array }
let cachedReferenceBuffers: ReferenceBuffers | null = null
function referenceBuffers(): ReferenceBuffers {
  if (cachedReferenceBuffers) return cachedReferenceBuffers
  const table = new Float64Array(REF_TABLE_SIZE)
  for (let i = 0; i < REF_TABLE_SIZE; i++) table[i] = ((i * 2654435761) >>> 0) / 4294967296 - 0.5
  const trie = new Int32Array(REF_TRIE_SIZE)
  for (let i = 0; i < REF_TRIE_SIZE; i++) trie[i] = ((i * 1103515245 + 12345) >>> 16) & (REF_TRIE_SIZE - 1)
  cachedReferenceBuffers = { table, trie, workF: new Float64Array(24), workI: new Int32Array(24) }
  return cachedReferenceBuffers
}

function runPickSlotReference(seed: number): number {
  const { table, trie, workF, workI } = referenceBuffers()
  let x = (seed * 2654435761) | 0 || 1
  let acc = 0
  let node = seed & (REF_TRIE_SIZE - 1)
  for (let r = 0; r < REF_ROUNDS; r++) {
    for (let k = 0; k < 24; k++) {
      x ^= x << 13; x ^= x >>> 17; x ^= x << 5
      const z = table[x >>> 16]
      x ^= x << 13; x ^= x >>> 17; x ^= x << 5
      workF[k] = z * 1.37 + table[x >>> 16]
      workI[k] = k
    }
    for (let i = 1; i < 24; i++) {
      const v = workI[i]
      const kv = workF[v]
      let j = i - 1
      while (j >= 0 && workF[workI[j]] < kv) {
        workI[j + 1] = workI[j]
        j--
      }
      workI[j + 1] = v
    }
    node = trie[(node ^ workI[0]) & (REF_TRIE_SIZE - 1)]
    let rankSum = 0
    for (let i = 0; i < 12; i++) {
      const ki = workF[i]
      let slot = 0
      for (let u = 0; u < i; u++) slot += +(workF[u] <= ki)
      for (let u = i + 1; u < 12; u++) slot += +(workF[u] < ki)
      rankSum += slot * workI[i]
    }
    acc += workF[workI[0]] - workF[workI[23]] + (rankSum + node) * 1e-6
  }
  return acc
}

function trimmedMean(values: number[], trimFraction = 0.05): number {
  if (!values.length) throw Error('No reference samples')
  const sorted = [...values].sort((a, b) => a - b)
  const trim = Math.floor(sorted.length * trimFraction)
  const slice = sorted.slice(trim, sorted.length - trim)
  return slice.reduce((sum, value) => sum + value, 0) / slice.length
}

function scaledPickSlotLimits(refSamples: number[], baselineRefMs = REF_BASELINE_MEDIAN_MS) {
  if (!(baselineRefMs > 0) || !Number.isFinite(baselineRefMs)) throw Error(`Invalid baseline reference ms: ${baselineRefMs}`)
  if (!refSamples.length || refSamples.some(value => !Number.isFinite(value) || value < 0)) {
    throw Error('Reference timing samples must be non-empty finite non-negative numbers')
  }
  const ref = summarize(refSamples)
  if (!ref) throw Error('No reference samples')
  const refTrimmedMean = trimmedMean(refSamples)
  const medianScale = Math.max(1, ref.median / baselineRefMs)
  const firstScale = Math.max(medianScale, refTrimmedMean / baselineRefMs)
  const expectedRefP95 = baselineRefMs * (RUN_P95_LIMIT_MS / MEDIAN_LIMIT_MS) * medianScale
  const p95StallMs = Math.max(0, ref.p95 - expectedRefP95)
  return {
    ref,
    refTrimmedMean,
    medianScale,
    firstScale,
    medianLimitMs: MEDIAN_LIMIT_MS * medianScale,
    p95LimitMs: RUN_P95_LIMIT_MS * medianScale + p95StallMs,
    firstCallLimitMs: FIRST_CALL_LIMIT_MS * firstScale + p95StallMs,
  }
}

Deno.test('pick slot limit scaling preserves CI limits on fast hosts and scales for slow or throttled hosts', () => {
  const approx = (actual: number, expected: number, label: string) => {
    if (Math.abs(actual - expected) > 1e-6) throw Error(`${label}: expected ${expected}, got ${actual}`)
  }

  const fast = scaledPickSlotLimits(Array(100).fill(3.8), 5.0)
  approx(fast.medianScale, 1, 'fast medianScale')
  approx(fast.firstScale, 1, 'fast firstScale')
  approx(fast.medianLimitMs, 10, 'fast medianLimitMs')
  approx(fast.p95LimitMs, 15, 'fast p95LimitMs')
  approx(fast.firstCallLimitMs, 75, 'fast firstCallLimitMs')

  const ciWithStretch = scaledPickSlotLimits([...Array(90).fill(4.8), ...Array(10).fill(7.4)], 5.0)
  approx(ciWithStretch.medianLimitMs, 10, 'ci stretch medianLimitMs')
  approx(ciWithStretch.p95LimitMs, 15, 'ci stretch p95LimitMs')
  approx(ciWithStretch.firstCallLimitMs, 75, 'ci stretch firstCallLimitMs')

  const slowUniform = scaledPickSlotLimits(Array(100).fill(12.5), 5.0)
  approx(slowUniform.medianScale, 2.5, 'slow medianScale')
  approx(slowUniform.medianLimitMs, 25, 'slow medianLimitMs')
  approx(slowUniform.p95LimitMs, 37.5, 'slow p95LimitMs')
  approx(slowUniform.firstCallLimitMs, 187.5, 'slow firstCallLimitMs')

  // Simulates 50% CPU quota on a 100 ms CFS period: most calls finish unpreempted, while p95 includes a 50 ms stall.
  const cfsThrottled = scaledPickSlotLimits([...Array(85).fill(6.0), ...Array(15).fill(56.0)], 5.0)
  approx(cfsThrottled.medianScale, 1.2, 'cfs medianScale')
  approx(cfsThrottled.medianLimitMs, 12, 'cfs medianLimitMs')
  approx(cfsThrottled.p95LimitMs, 65, 'cfs additive p95LimitMs')
  approx(cfsThrottled.firstCallLimitMs, 75 * ((80 * 6 + 10 * 56) / 90 / 5.0) + 47, 'cfs trimmed firstCallLimitMs')

  const singleOutlier = scaledPickSlotLimits([...Array(99).fill(4.8), 1000], 5.0)
  approx(singleOutlier.medianLimitMs, 10, 'outlier medianLimitMs')
  approx(singleOutlier.p95LimitMs, 15, 'outlier p95LimitMs')
  approx(singleOutlier.firstCallLimitMs, 75, 'outlier firstCallLimitMs')

  for (const bad of [[], [-1], [NaN], [Infinity]]) {
    let failed = false
    try { scaledPickSlotLimits(bad, 5.0) } catch { failed = true }
    if (!failed) throw Error(`Accepted invalid reference samples: ${JSON.stringify(bad)}`)
  }
})

Deno.test('pick slot reference workload is deterministic and finite', () => {
  const first = runPickSlotReference(7)
  const repeat = runPickSlotReference(7)
  const other = runPickSlotReference(8)
  if (!Number.isFinite(first)) throw Error(`Non-finite reference checksum: ${first}`)
  if (first !== repeat) throw Error(`Reference checksum not deterministic: ${first} vs ${repeat}`)
  if (first === other) throw Error('Reference checksum did not vary with seed')
})

Deno.test('a league\'s pick slot projections after the first meet the 10 ms median and 15 ms p95 limits (scaled for slower hosts)', async () => {
  const { projectPickSlots } = await import('../../core/src/picks/projectedSlots.ts')
  const snapshot = JSON.parse(await Deno.readTextFile(new URL('../../core/tests/fixtures/pick-slot-snapshot.json', import.meta.url)))
  const time = (seed: number) => {
    const started = performance.now()
    projectPickSlots(snapshot, { seed })
    return performance.now() - started
  }
  const first = time(0)
  let refSink = runPickSlotReference(0)
  const shorter = { ...snapshot, lastYear: snapshot.lastYear - 1, picks: snapshot.picks.filter((pick: { year: number }) => pick.year < snapshot.lastYear) }
  const samples: number[] = []
  const refSamples: number[] = []
  for (let seed = 1; seed <= 200; seed++) {
    if (seed % 2 === 1) {
      const started = performance.now()
      refSink += runPickSlotReference(seed)
      refSamples.push(performance.now() - started)
    }
    projectPickSlots(shorter, { seed })
    samples.push(time(seed))
  }
  if (!Number.isFinite(refSink)) throw Error(`Invalid reference checksum: ${refSink}`)
  const out = Deno.env.get('PICK_SLOT_SAMPLES')
  if (out) await Deno.writeTextFile(out, JSON.stringify({ first, samples }) + '\n', { append: true })
  const result = summarize(samples)
  if (!result) throw Error('No timing samples')
  const limits = scaledPickSlotLimits(refSamples)
  console.log(
    `pick slot projection ms: first ${first.toFixed(2)} (limit ${limits.firstCallLimitMs.toFixed(2)}), ` +
    `then median ${result.median.toFixed(2)} (limit ${limits.medianLimitMs.toFixed(2)}) ` +
    `p95 ${result.p95.toFixed(2)} (limit ${limits.p95LimitMs.toFixed(2)}) max ${result.max?.toFixed(2)}; ` +
    `ref median ${limits.ref.median.toFixed(2)} p95 ${limits.ref.p95.toFixed(2)} trim ${limits.refTrimmedMean.toFixed(2)} ` +
    `(scale ${limits.medianScale.toFixed(2)}x/${limits.firstScale.toFixed(2)}x)`,
  )
  if (result.median >= limits.medianLimitMs || result.p95 >= limits.p95LimitMs) {
    throw Error(`Pick slot projection too slow after the first call: ${JSON.stringify({ result, limits })}`)
  }
  if (first >= limits.firstCallLimitMs) {
    throw Error(`First pick slot projection too slow: ${first.toFixed(2)} ms (limit ${limits.firstCallLimitMs.toFixed(2)} ms)`)
  }
})
