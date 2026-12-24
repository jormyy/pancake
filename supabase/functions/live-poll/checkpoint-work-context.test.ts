import assert from 'node:assert/strict'
import { createCheckpointPoller } from './checkpoint.ts'
import type { CheckpointGame, LiveTick } from './checkpoint.ts'

// This test runs in its own module: on Deno 2.1.4 (the Supabase Edge Runtime's Deno), AsyncLocalStorage
// work here left later timer-based tests in the same module stalled with an unresolved event loop.

const start=Date.parse('2026-10-31T23:00:00Z')
const date='2026-10-31'
const row=(id='game'):CheckpointGame=>({id,nba_game_id:`002-${id}`,game_date:date,status:'InProgress',game_time:null,
  home_team:'BOS',away_team:'NYK',checkpoint_at:new Date(start).toISOString(),checked_at:null,home_score:0,away_score:0,needs_final_check:false} as CheckpointGame)
const result=(id='game'):LiveTick=>({lines:24,keepRunning:true,worked:true,failures:[],scoreRetries:0,tickRetries:0,importedGameIds:[id]})

Deno.test('expired provider work retains fair order through the real work context',async()=>{
  const {withWorkContext,workFetch}=await import('../_shared/workContext.ts')
  const original=globalThis.fetch
  let now=start,healthy=0,controller=new AbortController()
  const attempted=new Map<string,number>()
  const games=Array.from({length:6},(_,index)=>({...row(`game-${index}`),checkpoint_at:null}))
  globalThis.fetch=()=>Promise.resolve(Response.json({ok:true}))
  const attempt=async(_holder:string,id:string)=>{await workFetch('http://database.invalid/attempt');attempted.set(id,now)}
  const dependencies={now:()=>now,load:async()=>[...games].sort((a,b)=>(attempted.get(a.id)??0)-(attempted.get(b.id)??0)),
    snapshot:async()=>{throw new Error('503')},attempt,
    ingest:async(_holder:string,ids?:ReadonlySet<string>)=>{
      const id=[...ids!][0]
      if(id!=='game-5'){now+=18000;controller.abort();throw new Error('Provider deadline')}
      healthy++;return result(id)
    },record:async()=>{}}
  try {
    for(let worker=0;worker<3;worker++) {
      const tick=createCheckpointPoller(dependencies)
      for(let number=0;number<4;number++) {
        controller=new AbortController()
        await withWorkContext({signal:controller.signal},()=>tick('holder'))
        now+=30000
      }
    }
    assert.ok(healthy>0)
    assert.ok(attempted.size===6)
  }finally {globalThis.fetch=original}
})
