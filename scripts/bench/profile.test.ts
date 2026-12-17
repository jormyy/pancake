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

// The feature's speed bound: each league's pick projection finishes under 10 ms. The fixture is a real league in
// week 9 with 150 picks; the median and p95 of warm runs carry the bound, and the report keeps the slowest run.
Deno.test('a league\'s pick slot projection runs under 10 ms', async () => {
  const { projectPickSlots } = await import('../../core/src/picks/projectedSlots.ts')
  const snapshot = JSON.parse(await Deno.readTextFile(new URL('../../core/tests/fixtures/pick-slot-snapshot.json', import.meta.url)))
  for (let seed = 0; seed < 40; seed++) projectPickSlots(snapshot, { seed })
  const samples: number[] = []
  for (let seed = 0; seed < 200; seed++) {
    const started = performance.now()
    projectPickSlots(snapshot, { seed })
    samples.push(performance.now() - started)
  }
  const result = summarize(samples)
  if (!result) throw Error('No timing samples')
  console.log(`pick slot projection ms: median ${result.median.toFixed(2)} p95 ${result.p95.toFixed(2)} max ${result.max?.toFixed(2)}`)
  if (result.median >= 10 || result.p95 >= 10) throw Error(`Pick slot projection too slow: ${JSON.stringify(result)}`)
})
