import { afterEach, describe, expect, it, vi } from 'vitest'
import { copyFile, mkdir, mkdtemp, rm, readdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { run } from '../../packages/pancake-cli/bin/pancake.mjs'
import contract from '../../packages/pancake-cli/schemas/v2.json'
import options from '../../packages/pancake-cli/schemas/options-v2.json'
import { createPublicHandler } from '../../supabase/functions/api/public/handler'
import { modelObservation } from '../../supabase/functions/api/public/policy'
import fixture from '../fixtures/public-cli/league-v2.json'

const league='11111111-1111-4111-8111-111111111111'
const temporary:string[]=[]
afterEach(async()=>{vi.restoreAllMocks();await Promise.all(temporary.splice(0).map(dir=>rm(dir,{recursive:true,force:true})))})
async function invoke(args:string[],extra:Record<string,unknown>={}) {
  let stdout='',stderr=''
  const code=await run(args,{stdout:{isTTY:false,write:(value:string)=>{stdout+=value}},stderr:{write:(value:string)=>{stderr+=value}},env:{},...extra})
  return {code,stdout,stderr}
}
const args=['teams','--league',league,'--api-url','http://localhost:58921','--no-cache']
describe('public CLI v2',()=>{
  it.each(Object.keys(contract.resources))('reads %s without credentials',async name=>{
    const result=await invoke([name,'--fixture','tests/fixtures/public-cli/league-v2.json',...(name==='leagues'?[]:['--league',league]),...(name==='rosters'?['--team',league]:[]),...(name==='player-games'?['--week','1']:[])])
    expect(result.code).toBe(0)
    expect(JSON.parse(result.stdout).version).toBe(2)
    expect(JSON.parse(result.stdout).items).toHaveLength(1)
    expect(result.stderr).toBe('')
  })
  it('keeps a null-ended semifinal in week 19 only and the final in both weeks of a saved bracket', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'pancake-bracket-'))
    temporary.push(dir)
    const file = path.join(dir, 'bracket.json')
    const resource = fixture.resources['playoff-bracket']
    const final = { ...resource.items[0], matchupType: 'playoff_final', weekNumber: 20, endWeekNumber: 21, homeTeamId: league }
    const single = { ...final, id: 'single', matchupType: 'playoff_semifinal', weekNumber: 19, endWeekNumber: 19 }
    const legacy = { ...single, id: 'legacy', endWeekNumber: null, playoffPosition: 2 }
    const items = [single, legacy, final]
    await writeFile(file, JSON.stringify({ resources: { 'playoff-bracket': { ...resource, items } } }))
    const check = async (week: number, expected: typeof items, team = league) => {
      const result = await invoke(['playoff-bracket', '--fixture', file, '--league', league, '--week', String(week), '--team', team])
      expect(result.code).toBe(0)
      const model = modelObservation('playoff-bracket', items, { league, week, team })
      expect({ cli: JSON.parse(result.stdout).items, model: model.items }).toEqual({ cli: expected, model: expected })
    }
    await check(19, [single, legacy])
    await check(20, [final])
    await check(21, [final])
    await check(22, [])
    await check(21, [], '22222222-2222-4222-8222-222222222222')
  })
  it('describes commands offline and removes the operator command',async()=>{
    const description=JSON.parse((await invoke(['describe'])).stdout)
    expect(description.commands).toContain('leagues')
    expect(description.commands).not.toContain('db-health')
    expect((await invoke(['db-health'])).code).toBe(2)
    expect((await invoke(['teams','--token','secret'])).code).toBe(2)
    expect((await invoke(['explain','trades.completedAt'])).code).toBe(0)
  })
  it('sends no authorization and retries only safe transient failures',async()=>{
    let calls=0
    const result=await invoke(args,{fetch:async(url:string,init:RequestInit)=>{
      expect(url).toContain('/public/v2/teams')
      expect(new Headers(init.headers).has('authorization')).toBe(false)
      expect(init.redirect).toBe('error')
      expect(init.signal).toBeInstanceOf(AbortSignal)
      calls++
      return calls<3?new Response('',{status:503}):Response.json(fixture.resources.teams)
    }})
    expect(result.code).toBe(0)
    expect(calls).toBe(3)
  })
  it.each([[400,2],[404,4],[429,5],[500,7]])('maps HTTP %i to exit %i',async(status,code)=>{
    let calls=0
    const result=await invoke(args,{fetch:async()=>{calls++;return new Response('SECRET',{status})}})
    expect(result.code).toBe(code)
    expect(calls).toBe(1)
    expect(result.stdout).toBe('')
    expect(result.stderr).not.toContain('SECRET')
  })
  it.each([502,503,504])('retains HTTP %i failure when the retry budget expires',async status=>{
    const controller=new AbortController()
    vi.spyOn(AbortSignal,'timeout').mockReturnValue(controller.signal)
    let calls=0
    const result=await invoke(args,{fetch:async()=>{
      calls++
      controller.abort()
      return new Response('PRIVATE SERVER DETAIL',{status})
    }})
    expect(result.code).toBe(7)
    expect(calls).toBe(1)
    expect(result.stdout).toBe('')
    expect(result.stderr).not.toContain('PRIVATE SERVER DETAIL')
    expect(result.stderr).not.toContain('Could not reach')
  })
  it.each([false,true])('classifies a transport timeout after an earlier response=%s',async answered=>{
    const controller=new AbortController()
    vi.spyOn(AbortSignal,'timeout').mockReturnValue(controller.signal)
    let calls=0
    const result=await invoke(args,{fetch:async()=>{
      if(answered && calls++===0)return new Response('',{status:503})
      controller.abort()
      throw new DOMException('aborted','AbortError')
    }})
    expect(result.code).toBe(answered?7:6)
    expect(result.stdout).toBe('')
  })
  it.each([{}, {PANCAKE_API_URL:'http://localhost:58921'}])('rejects missing scope locally with instructions',async env=>{
    let calls=0
    const fetch=async()=>{calls++;throw new Error('network must not run')}
    const missing=await invoke(['standings','--json'],{env,fetch})
    expect(missing.code).toBe(2)
    expect(missing.stdout).toBe('')
    expect(JSON.parse(missing.stderr).error.message).toBe('--league is required; run `pancake leagues` to find league IDs')
    const roster=await invoke(['rosters','--league',league,'--json'],{env,fetch})
    expect(roster.code).toBe(2)
    expect(JSON.parse(roster.stderr).error.message).toContain('pancake teams --league ID')
    expect(calls).toBe(0)
  })
  it.each(['league','team','player','draft','trade'])('rejects malformed --%s locally',async key=>{
    let calls=0
    const result=await invoke(['teams',...(key==='league'?[]:['--league',league]),`--${key}`,'bad'],{fetch:async()=>{calls++;throw new Error('network must not run')}})
    expect(result.code).toBe(2)
    expect(result.stdout).toBe('')
    expect(JSON.parse(result.stderr).error.message).toContain(`--${key} must be a UUID`)
    expect(calls).toBe(0)
  })
  it.each(['league','team','player','draft','trade'])('explains a bare --%s option',async key=>{
    const result=await invoke(['teams',`--${key}`],{fetch:async()=>{throw new Error('network must not run')}})
    expect(result.code).toBe(2)
    expect(JSON.parse(result.stderr).error.message).toContain('run `pancake')
  })
  it('distinguishes a valid but absent public ID',async()=>{
    expect((await invoke(args,{fetch:async()=>new Response('',{status:404})})).code).toBe(4)
  })
  it('uses the documented production default and explicit URL overrides',async()=>{
    const urls:string[]=[]
    const fetch=async(url:string)=>{urls.push(url);return Response.json(fixture.resources.leagues)}
    expect((await invoke(['leagues','--json','--no-cache'],{fetch})).code).toBe(0)
    expect((await invoke(['leagues','--no-cache'],{env:{PANCAKE_API_URL:'http://localhost:58921'},fetch})).code).toBe(0)
    expect((await invoke(['leagues','--api-url','http://127.0.0.1:58922','--no-cache'],{env:{PANCAKE_API_URL:'http://localhost:58921'},fetch})).code).toBe(0)
    expect(urls.map(url=>new URL(url).origin)).toEqual(['https://ceeytbfmwsnzalxlkalc.supabase.co','http://localhost:58921','http://127.0.0.1:58922'])
    expect(urls[0]).toContain('/functions/v1/api/public/v2/leagues')
  })
  it('enforces output bounds and schema versions',async()=>{
    expect((await invoke(args,{fetch:async()=>new Response('x'.repeat(2097153))})).code).toBe(7)
    expect((await invoke(args,{fetch:async()=>Response.json({...fixture.resources.teams,version:1})})).code).toBe(7)
    expect((await invoke(args,{fetch:async()=>Response.json({...fixture.resources.teams,private:'SECRET'})})).code).toBe(7)
  })
  it.each([204,200])('classifies an empty HTTP %i body as an invalid server response',async status=>{
    let calls=0
    const result=await invoke(args,{fetch:async()=>{calls++;return new Response(null,{status})}})
    expect(result.code).toBe(7)
    expect(result.stdout).toBe('')
    expect(calls).toBe(1)
  })
  it('classifies an interrupted HTTP response as a server failure',async()=>{
    const body=new ReadableStream({start(controller){controller.error(new TypeError('terminated'))}})
    const result=await invoke(args,{fetch:async()=>new Response(body)})
    expect(result.code).toBe(7)
    expect(result.stdout).toBe('')
  })
  it('does not retry unexpected response failures as network errors',async()=>{
    let calls=0
    const result=await invoke(args,{fetch:async()=>{calls++;throw new Error('invalid response implementation')}})
    expect(result.code).toBe(7)
    expect(calls).toBe(1)
  })
  it.each(['asc','desc'])('breaks tied custom draft sorts by ascending ID with %s primary direction',async direction=>{
    const directory=await mkdtemp(path.join(tmpdir(),'public-cli-ties-'));temporary.push(directory)
    const data=structuredClone(fixture)
    const high='ffffffff-ffff-4fff-8fff-ffffffffffff'
    const low='00000000-0000-4000-8000-000000000000'
    data.resources.drafts.items=[{...data.resources.drafts.items[0],id:high},{...data.resources.drafts.items[0],id:low}]
    const filename=path.join(directory,'ties.json')
    await writeFile(filename,JSON.stringify(data))
    const options=['drafts','--league',league,'--fixture',filename,'--sort','seasonYear','--direction',direction,'--limit','1']
    const first=JSON.parse((await invoke(options)).stdout)
    expect(first.items[0].id).toBe(low)
    const second=JSON.parse((await invoke([...options,'--cursor',first.nextCursor])).stdout)
    expect(second.items[0].id).toBe(high)
    expect(second.nextCursor).toBeNull()
  })
  it('revalidates public cache entries without token-based keys',async()=>{
    const directory=await mkdtemp(path.join(tmpdir(),'public-cli-cache-'));temporary.push(directory)
    let calls=0
    const fetch=async(_url:string,init:RequestInit)=>{
      calls++
      if(calls===1)return Response.json(fixture.resources.teams,{headers:{etag:'"public"'}})
      expect(new Headers(init.headers).get('if-none-match')).toBe('"public"')
      return new Response(null,{status:304})
    }
    const options=['teams','--league',league,'--api-url','http://localhost:58921','--cache-dir',directory]
    expect(await invoke(options,{fetch})).toEqual(await invoke(options,{fetch}))
    const files=await readdir(directory)
    expect(files).toHaveLength(1)
    expect(await readFile(path.join(directory,files[0]),'utf8')).not.toContain('token')
  })
  it('does not print a cached body after an error',async()=>{
    for(const status of [500,404]){
      const directory=await mkdtemp(path.join(tmpdir(),'public-cli-cache-'));temporary.push(directory)
      let calls=0
      const fetch=async(_url:string,init:RequestInit)=>{
        calls++
        if(calls===1)return Response.json(fixture.resources.teams,{headers:{etag:'"public"'}})
        expect(new Headers(init.headers).get('if-none-match')).toBe('"public"')
        return new Response('SECRET',{status})
      }
      const options=['teams','--league',league,'--api-url','http://localhost:58921','--cache-dir',directory]
      const primed=await invoke(options,{fetch})
      expect(primed.code).toBe(0)
      expect(JSON.parse(primed.stdout).items).toHaveLength(1)
      const result=await invoke(options,{fetch})
      expect(result.code).toBe(status===404?4:7)
      expect(result.stdout).toBe('')
      expect(result.stderr).not.toContain('SECRET')
    }
  })
})

// A traded 2028 first-round pick as public_read_v2 returns it after the daily slot projection: ten slot odds that sum
// to one, and tier odds and a trade value read from them.
const pick={id:'6f1c2b0e-4d1a-4c3e-9a57-1b2d3e4f5a60',leagueId:league,seasonYear:2028,round:1,
  teamId:'2c9a51d4-7e0b-4f6a-8d3c-5b1e9f2a7c44',teamName:'Harbor Hawks',originalTeamId:'8e4d2f17-3b6c-4a95-b0e1-7c2a9d5f3e18',originalTeamName:'Lakeside Owls',
  isUsed:false,usedAt:null,predictedTradeValue:50.6,predictedValueBands:{early:58,mid:40,late:27},predictedTierOdds:{early:0.6267,mid:0.32,late:0.0533},
  predictedAt:'2026-12-17T10:00:06.204+00:00',predictionVersion:'slot-sim-v1',
  projectedSlot:3,projectedSlotOdds:[0.12,0.21,0.24,0.17,0.11,0.07,0.04,0.02,0.01,0.01],slotProjectionVersion:'slot-sim-v1',slotProjectedAt:'2026-12-17T10:00:04.512+00:00'}
const slotFields=['projectedSlot','projectedSlotOdds','slotProjectionVersion','slotProjectedAt']
const earlierPick=Object.fromEntries(Object.entries(pick).filter(([key])=>!slotFields.includes(key)))
type Fields=Record<string,{'x-extension'?:string}>
type Contract={resources:Record<string,{properties:{items:{items:{properties:Fields}}}}>}
// The 2.0.0 package shipped this contract and option list without the extension fields. Its validator differs from
// this one only for optional fields, and that contract has none, so this file with it behaves as the installed client.
async function releasedClient() {
  const directory=await mkdtemp(path.join(tmpdir(),'public-cli-2.0.0-'));temporary.push(directory)
  const shipped=structuredClone(contract) as Contract
  const added=new Set<string>()
  for(const resource of Object.values(shipped.resources)){
    const fields=resource.properties.items.items.properties
    for(const [key,field] of Object.entries(fields)) if(field['x-extension']){added.add(key);delete fields[key]}
  }
  const shippedOptions=structuredClone(options) as Record<string,{sorts:string[]}>
  for(const resource of Object.values(shippedOptions)) resource.sorts=resource.sorts.filter(key=>!added.has(key))
  await mkdir(path.join(directory,'bin'));await mkdir(path.join(directory,'schemas'))
  await copyFile('packages/pancake-cli/bin/pancake.mjs',path.join(directory,'bin','pancake.mjs'))
  await writeFile(path.join(directory,'schemas','v2.json'),JSON.stringify(shipped))
  await writeFile(path.join(directory,'schemas','options-v2.json'),JSON.stringify(shippedOptions))
  return (await import(pathToFileURL(path.join(directory,'bin','pancake.mjs')).href)).run as typeof run
}
function server(rows:Record<string,unknown>[]) {
  const asked:(string|null)[]=[]
  const handler=createPublicHandler({admit:async()=>({status:200}),read:async()=>({status:200,items:rows,hasMore:false})},()=>0)
  const fetch=async(url:string,init:RequestInit)=>{
    const request=new Request(url,init)
    asked.push(request.headers.get('pancake-extensions'))
    return (await handler(request,new URL(url).pathname))!
  }
  return {asked,fetch}
}
async function readPicks(client:typeof run,fetch:(url:string,init:RequestInit)=>Promise<Response>) {
  let stdout='',stderr=''
  const code=await client(['pick-values','--league',league,'--api-url','http://localhost:58921','--no-cache','--json'],
    {stdout:{isTTY:false,write:(value:string)=>{stdout+=value}},stderr:{write:(value:string)=>{stderr+=value}},env:{},fetch})
  return {code,stderr,items:code===0?JSON.parse(stdout).items:[]}
}
describe('pick slot fields across CLI generations',()=>{
  it('serves an installed 2.0.0 client the pick-values shape it shipped with',async()=>{
    const {asked,fetch}=server([pick])
    const result=await readPicks(await releasedClient(),fetch)
    expect(result).toEqual({code:0,stderr:'',items:[earlierPick]})
    expect(asked).toEqual([null])
  })
  it('gives the 2.1.0 client each pick\'s projected slot and odds',async()=>{
    const {asked,fetch}=server([pick])
    const result=await readPicks(run,fetch)
    expect(result).toEqual({code:0,stderr:'',items:[pick]})
    expect(asked).toEqual(['pick-slots'])
  })
  it('lets the 2.1.0 client read pick-values from a server without the slot fields',async()=>{
    const fetch=async()=>Response.json({$schema:'urn:pancake:public:v2:pick-values',version:2,resource:'pick-values',items:[earlierPick],nextCursor:null})
    expect(await readPicks(run,fetch)).toEqual({code:0,stderr:'',items:[earlierPick]})
  })
  it('rejects a slot field outside its schema',async()=>{
    const fetch=async()=>Response.json({$schema:'urn:pancake:public:v2:pick-values',version:2,resource:'pick-values',items:[{...pick,projectedSlot:'3'}],nextCursor:null})
    const result=await readPicks(run,fetch)
    expect(result.code).toBe(7)
    expect(JSON.parse(result.stderr).error.message).toBe('Invalid response field type')
  })
})
