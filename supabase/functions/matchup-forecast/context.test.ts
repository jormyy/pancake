import { deepStrictEqual, equal, rejects, throws } from 'node:assert/strict'

Deno.env.set('SUPABASE_URL', 'http://127.0.0.1:56221')
Deno.env.set('PANCAKE_SUPABASE_SECRET_KEY', 'synthetic-unit-test')
const { loadForecastContext } = await import('./context.ts')
const packed=()=>({wireVersion:1,matchupId:'matchup',observedAt:'2026-11-01T12:00:00Z',today:'2026-11-01',weekEnd:'2026-11-07',isFinalized:false,teams:[],roster:[],games:[],projections:[],lineups:[],templates:[],seasonAverages:[],automaticMembers:[],previous:null})

type RpcCall = { name: string; args: Record<string, string | undefined> }

const forecastDates = ['2026-11-02', '2026-11-03']

const prepareSequence = (dates: string[]): RpcCall[] => [
  { name: 'prepare_matchup_forecast_inputs', args: { p_matchup_id: 'matchup' } },
  ...dates.map(date => ({ name: 'prepare_matchup_forecast_inputs', args: { p_matchup_id: 'matchup', p_game_date: date } })),
  { name: 'get_compact_matchup_forecast_context', args: { p_matchup_id: 'matchup' } },
]

const assertPrepareSequence = (calls: RpcCall[], expectedDates: string[]) => {
  const names = calls.map(call => call.name)
  equal(names.at(-1), 'get_compact_matchup_forecast_context')
  equal(names.filter(name => name === 'get_compact_matchup_forecast_context').length, 1)
  const prepares = calls.slice(0, -1)
  prepares.forEach(call => equal(call.name, 'prepare_matchup_forecast_inputs'))
  const [initial, ...dated] = prepares
  equal(initial.args.p_matchup_id, 'matchup')
  equal(Object.hasOwn(initial.args, 'p_game_date'), false)
  dated.forEach(call => equal(call.args.p_matchup_id, 'matchup'))
  const dates = dated.map(call => call.args.p_game_date)
  equal(dates.every(date => typeof date === 'string'), true)
  deepStrictEqual([...dates].sort(), [...expectedDates].sort())
}

Deno.test('forecast workers prepare each missing date before reading cached inputs', async () => {
  const nativeFetch = globalThis.fetch
  const calls: RpcCall[] = []
  globalThis.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input)
    const name = url.pathname.split('/').at(-1)!
    const args = JSON.parse(String((init as { body?: unknown } | undefined)?.body)) as RpcCall['args']
    calls.push({ name, args })
    return Promise.resolve(Response.json(name === 'prepare_matchup_forecast_inputs' ? args.p_game_date ? [] : forecastDates : packed()))
  }
  try {
    equal((await loadForecastContext('matchup')).matchupId, 'matchup')
    assertPrepareSequence(calls, forecastDates)
  } finally { globalThis.fetch = nativeFetch }
})

Deno.test('forecast preparation accepts any per-date completion order', () => {
  assertPrepareSequence(prepareSequence(['2026-11-03', '2026-11-02']), forecastDates)
})

Deno.test('forecast preparation rejects a missing date', () => {
  throws(() => assertPrepareSequence(prepareSequence(['2026-11-02']), forecastDates))
})

Deno.test('forecast preparation rejects an extra date', () => {
  throws(() => assertPrepareSequence(prepareSequence(['2026-11-02', '2026-11-03', '2026-11-04']), forecastDates))
})

Deno.test('forecast preparation rejects a wrong date', () => {
  throws(() => assertPrepareSequence(prepareSequence(['2026-11-02', '2026-11-04']), forecastDates))
})

Deno.test('forecast preparation rejects a duplicate replacing another date', () => {
  throws(() => assertPrepareSequence(prepareSequence(['2026-11-02', '2026-11-02']), forecastDates))
})

Deno.test('forecast preparation rejects an extra duplicate date', () => {
  throws(() => assertPrepareSequence(prepareSequence(['2026-11-02', '2026-11-03', '2026-11-03']), forecastDates))
})

Deno.test('forecast workers prepare all dates in one call with the batched backend', async () => {
  const nativeFetch = globalThis.fetch
  const calls: string[] = []
  globalThis.fetch = input => {
    const url = new URL(input instanceof Request ? input.url : input)
    const name = url.pathname.split('/').at(-1)!
    calls.push(name)
    return Promise.resolve(Response.json(name === 'prepare_matchup_forecast_inputs' ? [] : packed()))
  }
  try {
    equal((await loadForecastContext('matchup')).matchupId, 'matchup')
    deepStrictEqual(calls, ['prepare_matchup_forecast_inputs', 'get_compact_matchup_forecast_context'])
  } finally { globalThis.fetch = nativeFetch }
})

Deno.test('ten matchups loading a week of dates together keep to four database calls at a time', async () => {
  const nativeFetch = globalThis.fetch
  const week = Array.from({ length: 7 }, (_, day) => `2026-11-0${day + 1}`)
  let calls = 0, open = 0, most = 0
  globalThis.fetch = async (input, init) => {
    const name = new URL(input instanceof Request ? input.url : input).pathname.split('/').at(-1)!
    const args = JSON.parse(String((init as { body?: unknown } | undefined)?.body)) as RpcCall['args']
    calls++
    most = Math.max(most, ++open)
    await new Promise(resolve => setTimeout(resolve, 2))
    open--
    return Response.json(name === 'prepare_matchup_forecast_inputs' ? args.p_game_date ? [] : week : packed())
  }
  try {
    await Promise.all(Array.from({ length: 10 }, (_, index) => loadForecastContext(`matchup-${index}`)))
    deepStrictEqual({ calls, most }, { calls: 90, most: 4 })
  } finally { globalThis.fetch = nativeFetch }
})

Deno.test('a forecast waits again when another matchup is saving the same players', async () => {
  const nativeFetch = globalThis.fetch
  const answers: string[] = []
  globalThis.fetch = input => {
    const name = new URL(input instanceof Request ? input.url : input).pathname.split('/').at(-1)!
    const busy = !answers.length
    answers.push(busy ? 'busy' : name)
    if (busy) return Promise.resolve(Response.json({ code: '55P03', message: 'canceling statement due to lock timeout' }, { status: 500 }))
    return Promise.resolve(Response.json(name === 'prepare_matchup_forecast_inputs' ? [] : packed()))
  }
  try {
    equal((await loadForecastContext('matchup')).matchupId, 'matchup')
    deepStrictEqual(answers, ['busy', 'prepare_matchup_forecast_inputs', 'get_compact_matchup_forecast_context'])
  } finally { globalThis.fetch = nativeFetch }
})

Deno.test('forecast workers rebuild inputs after a source change and stop after three conflicts', async () => {
  const nativeFetch = globalThis.fetch
  let prepares = 0
  globalThis.fetch = input => {
    const url = new URL(input instanceof Request ? input.url : input)
    if (url.pathname.endsWith('/prepare_matchup_forecast_inputs')) { prepares++; return Promise.resolve(Response.json([])) }
    return Promise.resolve(Response.json({ code: 'PT409', message: 'Forecast inputs changed.' }, { status: 409 }))
  }
  try {
    await rejects(loadForecastContext('matchup'), error => (error as { code: string }).code === 'PT409')
    equal(prepares, 3)
  } finally { globalThis.fetch = nativeFetch }
})

Deno.test('forecast input decoding restores the original row contract',async()=>{
  const nativeFetch=globalThis.fetch
  globalThis.fetch=async input=>{
    const name=new URL(input instanceof Request?input.url:input).pathname.split('/').at(-1)
    return Response.json(name==='prepare_matchup_forecast_inputs'?[]:{...packed(),roster:[['member','player',false,false,'BOS',['PG'],null]]})
  }
  try {equal((await loadForecastContext('matchup')).roster[0].player_id,'player')}
  finally {globalThis.fetch=nativeFetch}
})
