import assert from 'node:assert/strict'
import { createCheckpointPoller, CHECKPOINT_INTERVAL_MS } from './checkpoint.ts'
import type { CheckpointGame, LiveTick } from './checkpoint.ts'

const start=Date.parse('2026-10-31T23:00:00Z')
const date='2026-10-31'
const row=(id='game'):CheckpointGame=>({id,nba_game_id:`002-${id}`,game_date:date,status:'InProgress',game_time:null,
  home_team:'BOS',away_team:'NYK',checkpoint_at:new Date(start).toISOString(),checked_at:null,home_score:0,away_score:0,needs_final_check:false} as CheckpointGame)
const result=(id='game'):LiveTick=>({lines:24,keepRunning:true,worked:true,failures:[],scoreRetries:0,tickRetries:0,importedGameIds:[id]})
const snapshot=(now:number,status='InProgress',mode='public')=>({version:1,mode,date,capturedAt:now,
  games:mode==='database'?[]:[{id:'002-game',nbaId:'002-game',espnId:null,status,updatedAt:now,
    home:{team:'BOS',score:0,players:[]},away:{team:'NYK',score:0,players:[]}}]})

Deno.test('shared ticks write only at the thirty-minute checkpoint',async()=>{
  let now=start,writes=0,records=0
  const game=row()
  const tick=createCheckpointPoller({now:()=>now,load:async()=>[game],snapshot:async()=>snapshot(now),
    ingest:async(_holder,ids,checkpointOnly)=>{assert.deepEqual([...ids!],['game']);assert.equal(checkpointOnly,true);writes++;return result()},
    record:async()=>{records++;game.checkpoint_at=new Date(now).toISOString()}})
  assert.equal(CHECKPOINT_INTERVAL_MS,1800000)
  for(let elapsed=0;elapsed<CHECKPOINT_INTERVAL_MS;elapsed+=30000){now=start+elapsed;await tick('holder')}
  assert.equal(writes,0)
  now=start+CHECKPOINT_INTERVAL_MS;await tick('holder')
  assert.equal(writes,1);assert.equal(records,1)
})

Deno.test('a public early start records its receipt before selected direct ingestion',async()=>{
  const game={...row(),status:'Scheduled',game_time:new Date(start+3600000).toISOString(),checkpoint_at:null}
  const calls:string[]=[]
  const tick=createCheckpointPoller({now:()=>start,load:async()=>[game],snapshot:async()=>snapshot(start),
    attempt:async(_holder,id)=>{assert.equal(id,game.id);calls.push('attempt')},
    start:async()=>{calls.push('start')},
    ingest:async(_holder,ids)=>{assert.deepEqual([...ids!],[game.id]);calls.push('import');return {...result(),importedGameIds:[]}},
    record:async()=>assert.fail('A missing direct import cannot advance a checkpoint')})
  await tick('holder');assert.deepEqual(calls,['start','attempt','import'])
})

Deno.test('the off switch restores unfiltered database ingestion',async()=>{
  let writes=0
  const tick=createCheckpointPoller({now:()=>start,load:async()=>[row()],snapshot:async()=>snapshot(start,'InProgress','database'),
    ingest:async(_holder,ids)=>{assert.equal(ids,undefined);writes++;return result()},record:async()=>assert.fail()})
  await tick('holder');await tick('holder');assert.equal(writes,2)
})

Deno.test('each failed import is isolated and never advances its checkpoint',async()=>{
  const games=[{...row('first'),checkpoint_at:null},{...row('second'),checkpoint_at:null}]
  const records:string[]=[]
  const tick=createCheckpointPoller({now:()=>start,load:async()=>games,snapshot:async()=>{throw new Error('503')},
    ingest:async(_holder,ids)=>ids!.has('first')?{...result('first'),failures:['unavailable']}:result('second'),
    record:async(_holder,ids)=>{records.push(...ids)}})
  const output=await tick('holder')
  assert.deepEqual(records,['second']);assert.deepEqual(output.failures,['unavailable'])
})

Deno.test('route failure does not block due finals or overdue checkpoints',async()=>{
  const calls:string[]=[]
  const games=[row(),{...row('overdue'),checkpoint_at:null},{...row('final'),status:'Final',needs_final_check:true}]
  const tick=createCheckpointPoller({now:()=>start,load:async()=>games,snapshot:async()=>{throw new Error('503')},
    ingest:async(_holder,ids)=>{const id=[...ids!][0];calls.push(id);return result(id)},record:async()=>{}})
  await tick('holder');assert.deepEqual(calls,['overdue','final'])
})

for(const stale of [false,true])Deno.test(`scheduled work recovers after tipoff with a ${stale?'stale':'scheduled'} public row`,async()=>{
  let imports=0
  const game={...row(),status:'Scheduled',game_time:new Date(start-3600000).toISOString(),checkpoint_at:null}
  const body=snapshot(start,'Scheduled');if(stale)body.games[0].updatedAt-=180000
  const tick=createCheckpointPoller({now:()=>start,load:async()=>[game],snapshot:async()=>body,
    ingest:async()=>{imports++;return result()},record:async()=>{}})
  await tick('holder');assert.equal(imports,1)
})

Deno.test('a final checkpoint stops only after the last active game imports and scores publish', async () => {
  const games = [row(), row('other')]
  const records: string[][] = []
  let failSync = false
  let boxLive = false
  const tick = createCheckpointPoller({
    now: () => start,
    load: async () => games,
    snapshot: async () => snapshot(start, 'Final'),
    ingest: async () => ({ ...result(), keepRunning: boxLive }),
    syncScores: async () => ({ scoreRetries: 0, failures: failSync ? ['score sync failed'] : [] }),
    record: async (_holder, ids) => { records.push(ids) },
  })
  assert.equal((await tick('holder')).keepRunning, true, 'Another live game is not due for a checkpoint')
  games.pop()
  failSync = true
  assert.equal((await tick('holder')).keepRunning, true, 'The score sync needs a retry')
  failSync = false
  boxLive = true
  assert.equal((await tick('holder')).keepRunning, true, 'The imported box is still live')
  boxLive = false
  assert.equal((await tick('holder')).keepRunning, false)
  assert.deepEqual(records, [['game'], ['game'], ['game']])
})

Deno.test('ESPN completion keeps requesting authoritative final checks',async()=>{
  let imports=0
  const body={...snapshot(start),games:snapshot(start).games.map(game=>({...game,completionPending:true}))}
  const tick=createCheckpointPoller({now:()=>start,load:async()=>[row()],snapshot:async()=>body,
    ingest:async()=>{imports++;return result()},record:async()=>{}})
  await tick('holder');await tick('holder');assert.equal(imports,2)
})

Deno.test('future scheduled work stays idle without a verified start',async()=>{
  let imports=0
  const game={...row(),status:'Scheduled',game_time:new Date(start+3600000).toISOString(),checkpoint_at:null}
  const tick=createCheckpointPoller({now:()=>start,load:async()=>[game],snapshot:async()=>snapshot(start,'Scheduled'),
    ingest:async()=>{imports++;return result()},record:async()=>{}})
  assert.equal((await tick('holder')).keepRunning,false);assert.equal(imports,0)
})

Deno.test('all discovered starts precede a slow recovery import',async()=>{
  let now=start
  const calls:string[]=[]
  const first={...row('first'),checkpoint_at:null}
  const early={...row('early'),status:'Scheduled',game_time:new Date(start+1800000).toISOString(),checkpoint_at:null}
  const body={...snapshot(start),games:[{...snapshot(start).games[0],id:'002-early',nbaId:'002-early'}]}
  const tick=createCheckpointPoller({now:()=>now,load:async()=>[first,early],snapshot:async()=>body,
    start:async game=>{calls.push(`start:${game.id}`)},attempt:async(_holder,id)=>{calls.push(`attempt:${id}`)},
    ingest:async(_holder,ids)=>{calls.push(`import:${[...ids!][0]}`);now+=18000;return result('first')},record:async()=>{}})
  await tick('holder')
  assert.equal(calls[0],'start:early')
  assert.ok(calls.includes('import:first'))
})

Deno.test('public start receipts use separate deadlines and rotate across ticks',async()=>{
  const games=[1,2,3].map(n=>({...row(`game-${n}`),status:'Scheduled',game_time:new Date(start+3600000).toISOString()}))
  const body={...snapshot(start),games:games.map(game=>({...snapshot(start).games[0],id:game.nba_game_id,nbaId:game.nba_game_id}))}
  const orders:string[][]=[],signals:AbortSignal[]=[]
  const tick=createCheckpointPoller({now:()=>start,load:async()=>games,snapshot:async()=>body,
    start:async(game,signal)=>{orders.at(-1)!.push(game.id);signals.push(signal)},
    ingest:async()=>({...result(),importedGameIds:[]}),record:async()=>assert.fail()})
  for(let n=0;n<2;n++){orders.push([]);await tick('holder')}
  assert.equal(new Set(signals).size,6)
  assert.notEqual(orders[0][0],orders[1][0])
})

Deno.test('the start phase reserves import time and resumes unfinished receipt order',async()=>{
  const now=Date.now
  const healthy={...row('healthy'),checkpoint_at:null}
  const early=Array.from({length:12},(_,n)=>({...row(`early-${n}`),status:'Scheduled',game_time:new Date(now()+3600000).toISOString()}))
  const attempts:string[][]=[]
  let imports=0
  const tick=createCheckpointPoller({now,load:async()=>[healthy,...early],
    snapshot:async()=>({...snapshot(now()),games:early.map(game=>({...snapshot(now()).games[0],id:game.nba_game_id,nbaId:game.nba_game_id}))}),
    start:async(game,signal)=>{
      attempts.at(-1)!.push(game.id)
      await new Promise<void>((_resolve,reject)=>{
        if(signal.aborted){reject(signal.reason);return}
        // An open request keeps Deno running; AbortSignal.timeout alone does not, and an early exit skips the tests below.
        const openRequest=setInterval(()=>{},1000)
        signal.addEventListener('abort',()=>{clearInterval(openRequest);reject(signal.reason)},{once:true})
      })
    },
    ingest:async(_holder,ids,...args)=>{assert.equal(((args as unknown[])[1] as AbortSignal|undefined)?.aborted,true);if(ids!.has('healthy'))imports++;return {...result(),importedGameIds:[]}},record:async()=>assert.fail()})
  attempts.push([])
  const began=now()
  await tick('holder')
  assert.equal(imports,1,'Slow receipts must leave time for a healthy import')
  assert.ok(now()-began<6000,'The receipt phase has one five-second budget')
  assert.deepEqual(attempts[0],['early-0','early-1','early-2','early-3'])
  attempts.push([])
  await tick('holder')
  assert.equal(attempts[1][0],'early-4')
  assert.equal(imports,2)
})

Deno.test('overdue scheduled games retain attempt backoff unless a fresh public start arrives',async()=>{
  let now=start,imports=0,live=false
  const game={...row(),status:'Scheduled',game_time:new Date(start-5400000).toISOString(),checkpoint_at:null,checked_at:new Date(start-5000).toISOString()}
  const tick=createCheckpointPoller({now:()=>now,load:async()=>[game],snapshot:async()=>snapshot(now,live?'InProgress':'Scheduled'),
    attempt:async()=>{game.checked_at=new Date(now).toISOString()},
    ingest:async()=>{imports++;return {...result(),importedGameIds:[]}},record:async()=>assert.fail()})
  for(let n=0;n<4;n++){await tick('holder');now+=30000}
  assert.equal(imports,0)
  now=start+CHECKPOINT_INTERVAL_MS
  await tick('holder')
  assert.equal(imports,1)
  now+=30000;live=true
  await tick('holder')
  assert.equal(imports,2)
})

Deno.test('batched checkpoint sync runs once per tick, isolates game failures, and blocks recording when score sync fails', async () => {
  const games = [
    { ...row('first'), checkpoint_at: null },
    { ...row('failed'), checkpoint_at: null },
    { ...row('third'), checkpoint_at: null },
  ]
  const body = { ...snapshot(start), games: games.map(g => ({ ...snapshot(start).games[0], id: g.nba_game_id, nbaId: g.nba_game_id })) }
  const syncCalls: boolean[] = []
  const recorded: string[][] = []
  const seenStates = new Set<unknown>()
  let failSync = false
  const tick = createCheckpointPoller({
    now: () => start,
    load: async () => games,
    snapshot: async () => body,
    beginTick: () => ({ id: Symbol('tick') }),
    ingest: async (_holder, ids, _checkpointOnly, _signal, tickState) => {
      seenStates.add(tickState)
      const id = [...ids!][0]
      return id === 'failed' ? { ...result(id), failures: ['box error'], importedGameIds: [] } : result(id)
    },
    syncScores: async checkpointOnly => {
      syncCalls.push(checkpointOnly)
      return failSync ? { scoreRetries: 0, failures: ['score sync failed'] } : { scoreRetries: 1, failures: [] }
    },
    record: async (_holder, ids) => { recorded.push(ids) },
  })
  const output = await tick('holder')
  assert.equal(seenStates.size, 1)
  assert.deepEqual(syncCalls, [true])
  assert.deepEqual(recorded, [['first', 'third']])
  assert.equal(output.scoreRetries, 1)
  assert.deepEqual(output.failures, ['box error'])

  failSync = true
  const failedOutput = await tick('holder')
  assert.equal(syncCalls.length, 2)
  assert.equal(recorded.length, 1)
  assert.ok(failedOutput.failures.includes('score sync failed'))
})

Deno.test('slow checkpoint games stop before the shared sync reserve so finished games sync and record, and a failed sync retries even with zero new imports', async () => {
  let now = start
  const games: CheckpointGame[] = Array.from({ length: 6 }, (_, i) => ({ ...row(`slow-${i}`), checkpoint_at: null }))
  const body = () => ({ ...snapshot(now), games: games.map(g => ({ ...snapshot(now).games[0], id: g.nba_game_id, nbaId: g.nba_game_id })) })
  const importedOrder: string[] = []
  const recordedIds: string[] = []
  const syncFlags: boolean[] = []
  let failSync = false
  let failAllImports = false
  const tick = createCheckpointPoller({
    now: () => now,
    load: async () => games,
    snapshot: async () => body(),
    beginTick: () => ({ id: Symbol('tick') }),
    ingest: async (_holder, ids) => {
      const id = [...ids!][0]
      if (failAllImports) return { ...result(id), failures: ['down'], importedGameIds: [] }
      now += 3500
      importedOrder.push(id)
      return result(id)
    },
    syncScores: async checkpointOnly => {
      syncFlags.push(checkpointOnly)
      if (failSync) return { scoreRetries: 0, failures: ['sync error'] }
      now += 500
      return { scoreRetries: 0, failures: [] }
    },
    record: async (_holder, ids) => {
      for (const id of ids) {
        recordedIds.push(id)
        const game = games.find(g => g.id === id)!
        game.checkpoint_at = new Date(now).toISOString()
      }
    },
  })
  const firstStart = now
  const first = await tick('holder')
  assert.ok(now - firstStart < 18000, `Tick must finish inside 18s budget, took ${now - firstStart}ms`)
  assert.deepEqual(importedOrder, ['slow-0', 'slow-1', 'slow-2', 'slow-3'])
  assert.deepEqual(recordedIds, ['slow-0', 'slow-1', 'slow-2', 'slow-3'])
  assert.deepEqual(syncFlags, [true])
  assert.deepEqual(first.failures, [])

  now += 30000
  const second = await tick('holder')
  assert.deepEqual(recordedIds, ['slow-0', 'slow-1', 'slow-2', 'slow-3', 'slow-4', 'slow-5'])
  assert.equal(syncFlags.length, 2)
  assert.deepEqual(second.failures, [])

  // Final status keeps checkpointOnly false so a failed syncScores must retry on the next tick even with zero new imports.
  const retryGame: CheckpointGame = { ...row('retry'), status: 'Final', checkpoint_at: null, needs_final_check: true }
  games.push(retryGame)
  now += 30000
  failSync = true
  await tick('holder')
  assert.deepEqual(syncFlags.at(-1), false)
  assert.equal(retryGame.checkpoint_at, null)

  now += 30000
  failSync = false
  failAllImports = true
  await tick('holder')
  assert.equal(syncFlags.length, 4)
  assert.deepEqual(syncFlags.at(-1), false)
})
