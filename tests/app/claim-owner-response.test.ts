// @vitest-environment happy-dom
import { clearPersistentCaches } from '@/lib/persistent-cache'
import React from 'react'
import { act, render as mount, fireEvent, type RenderResult } from '@testing-library/react'
import { elements, textHosts } from '@/tests/helpers/dom-tree'
import { findAllMocks, findMock } from '@/tests/helpers/mock-host'
import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import ClaimPlayerScreen from '@/components/screens/modals/claim-player'
import { showAlert } from '@/lib/alert'
import { setSessionOwner } from '@/lib/session-cache-registry'
import { memberTransactionState } from '@/tests/helpers/fixtures'

/** Lets a click handler's awaited work finish. */
const settle = () => new Promise(resolve => setTimeout(resolve, 0))

vi.mock('@/lib/cache/screen-cache', () => ({ cachedScreenView: () => undefined, subscribeScreenView: () => () => {},
    readScreenView: async () => ({ context: { seasonId: 'season' }, player: await state.player(), roster: [], priority: 1, clearsAt: null,
        transactionState: await state.balance(), members: await state.members(), claims: [], taxiExitIds: [] }),
}))
vi.mock('@/lib/shared/season', () => ({ getCurrentSeasonId: async () => 'season' }))

const state=vi.hoisted(()=>({owner:'a',playerId:'target',waiverMode:'rolling',balance:vi.fn(),claim:vi.fn(),success:vi.fn(),report:vi.fn(),back:vi.fn(),player:vi.fn(),members:vi.fn()}))
vi.mock('@/lib/window-dimensions', () => ({ useWindowDimensions: () => ({ width: 1280, height: 900 }) }))
vi.mock('@/components/ui/MaterialIcons', async ()=>{ const { mockHost } = await import('@/tests/helpers/mock-host'); return ({default:mockHost('Icon')}) })
vi.mock('@/lib/navigation', ()=>({Stack:{Screen:()=>null},useLocalSearchParams:()=>({playerId:state.playerId}),useRouter:()=>({push:vi.fn()})}))
vi.mock('@/hooks/use-auth',()=>({useAuth:()=>({user:{id:state.owner}})}))
vi.mock('@/contexts/league-context',()=>({useLeagueContext:()=>({current:{id:'member-'+state.owner},currentLeague:{id:'league-'+state.owner,roster_size:20,ir_slots:2,taxi_slots:0,waiver_mode:state.waiverMode}})}))
vi.mock('@/hooks/use-online-status',()=>({useOnlineStatus:()=>true}))
vi.mock('@/components/ui/useGoBack',()=>({useGoBack:()=>state.back}))
vi.mock('@/components/ui',async ()=>{ const { mockHost } = await import('@/tests/helpers/mock-host'); return ({LoadingState:mockHost('LoadingState'),usePageMetrics:()=>({padX:16,usableWidth:1200}),PageHeader:({actions,onBack}:{actions:React.ReactNode;onBack:()=>void})=>React.createElement(mockHost('Header'),{onBack},actions)}) })
vi.mock('@/components/ui/ScreenFrame',async ()=>{ const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ScreenFrame:mockHost('ScreenFrame')}) })
vi.mock('@/components/Avatar',async ()=>{ const { mockHost } = await import('@/tests/helpers/mock-host'); return ({Avatar:mockHost('Avatar')}) })
vi.mock('@/components/EmptyState',async ()=>{ const { mockHost } = await import('@/tests/helpers/mock-host'); return ({EmptyState:mockHost('EmptyState')}) })
vi.mock('@/lib/league',()=>({getLeagueMembers:state.members}))
vi.mock('@/lib/roster',()=>({getRoster:async()=>[]}))
vi.mock('@/lib/players',()=>({getPlayer:state.player}))
vi.mock('@/lib/waivers',()=>({claimProcessDateLabel:()=> 'Tomorrow',claimProcessTimeLabel:()=> 'tomorrow',getMyWaiverPriority:async()=>1,scheduledClaimLabel: () => 'Tomorrow', getWaiverClearsAt:async()=>null,checkRosterHold: async () => [], submitWaiverClaim:state.claim}))
vi.mock('@/lib/roster-add-flow',()=>({loadAddLimitState:state.balance}))
vi.mock('@/lib/format',()=>({isIneligibleIR:()=>false,playerHeadshotUrl:()=>null}))
vi.mock('@/lib/pickup',async importOriginal=>({...await importOriginal<typeof import('@/lib/pickup')>(),addLimitSummary:()=>'',reportPickupError:state.report}))
vi.mock('@/hooks/use-add-limit-gate',()=>({useAddLimitGate:()=>({addBlockedReason:null,explainBlock:()=>false})}))
vi.mock('@/lib/alert',()=>({showAlert:vi.fn(),showSuccess:state.success}))
vi.mock('@/components/IRResolutionModal', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ IRResolutionModal: mockHost('IRResolutionModal') }) })
;(globalThis as {IS_REACT_ACT_ENVIRONMENT?:boolean}).IS_REACT_ACT_ENVIRONMENT=true
const render=()=>React.createElement(React.StrictMode,null,React.createElement(ClaimPlayerScreen))
let screen:RenderResult
const submit=()=>elements(screen.baseElement).filter(node => node.tagName === 'BUTTON' && node.getAttribute('aria-label') === 'Submit waiver claim')[0]
beforeEach(async()=>{activity.active=true;activity.epoch=0;clearPersistentCaches();vi.clearAllMocks();setSessionOwner('a');state.owner='a';state.playerId='target';state.waiverMode='rolling';state.balance.mockResolvedValue(memberTransactionState());state.members.mockImplementation(async()=>[{id:'member-'+state.owner,user_id:state.owner}]);state.player.mockResolvedValue({id:'target',display_name:'Claim target',nba_team:'BOS',eligible_positions:['PG']});state.claim.mockResolvedValue(undefined);await act(async()=>{screen=mount(render())})})
afterEach(async()=>{await act(async()=>screen?.unmount())})
it('keeps FAAB bidding visible and blocks claims until the balance retry succeeds', async () => {
    await act(async () => screen.unmount())
    clearPersistentCaches()
    state.waiverMode = 'faab'
    state.balance.mockResolvedValue(null)
    await act(async () => { screen = mount(render()) })
    const bid = () => screen.baseElement.querySelector<HTMLElement>('[aria-label="FAAB bid amount"]')!
    expect(bid()).toBeDefined()
    expect((submit() as HTMLButtonElement).disabled).toBe(true)
    await act(async () => fireEvent.click(submit()))
    expect(state.claim).not.toHaveBeenCalled()
    expect(textHosts(screen.baseElement).flatMap(node => node.textContent).join(' ')).not.toContain('of $0')
    const retry = screen.baseElement.querySelector<HTMLElement>('[aria-label="Retry FAAB balance"]')!
    state.balance.mockResolvedValue(memberTransactionState({ waiverMode: 'faab', faabBalance: 17 }))
    await act(async () => fireEvent.click(retry))
    expect((submit() as HTMLButtonElement).disabled).toBe(false)
    await act(async () => fireEvent.change(bid(), { target: { value: '8' } }))
    await act(async () => fireEvent.click(submit()))
    expect(state.claim).toHaveBeenCalledWith('member-a', 'league-a', 'target', undefined, { bidAmount: 8 })
})
it('keeps ordinary successful claims and same-owner failures actionable',async()=>{
 state.claim.mockRejectedValueOnce(new Error('Claim failed'))
 await act(async()=>fireEvent.click(submit()))
 expect(state.report).toHaveBeenCalledOnce();expect(state.back).not.toHaveBeenCalled()
 await act(async()=>fireEvent.click(submit()))
 expect(state.success).toHaveBeenCalledOnce();expect(state.back).toHaveBeenCalledOnce()
})
it.each(['success','failure'] as const)('tells a late %s once after the claim form closes, and does not go back',async outcome=>{
 let finish!:(value?:unknown)=>void
 state.claim.mockReturnValueOnce(new Promise((resolve,reject)=>{finish=outcome==='success'?resolve:reject}))
 await act(async()=>{fireEvent.click(submit())})
 await act(async()=>screen.unmount())
 await act(async()=>{finish(outcome==='failure'?new Error('Old claim failed'):undefined);await settle()})
 const sent=outcome==='success'
 expect(state.success).toHaveBeenCalledTimes(sent?1:0);expect(showAlert).toHaveBeenCalledTimes(sent?0:1)
 expect(state.report).not.toHaveBeenCalled();expect(state.back).not.toHaveBeenCalled()
})
it.each(['b','a'])('preserves the current %s owner claim after an account switch and late response',async currentOwner=>{
 let finishOld!:()=>void,finishNew!:()=>void
 state.claim.mockReturnValueOnce(new Promise<void>(resolve=>{finishOld=resolve})).mockReturnValueOnce(new Promise<void>(resolve=>{finishNew=resolve}))
 await act(async()=>{fireEvent.click(submit())})
 const switchTo=async(owner:string)=>{setSessionOwner(owner);state.owner=owner;await act(async()=>screen.rerender(render()))}
 await switchTo('b')
 if(currentOwner==='a')await switchTo('a')
 expect((submit() as HTMLButtonElement).disabled).toBe(false)
 await act(async()=>{fireEvent.click(submit())})
 expect(state.claim).toHaveBeenCalledTimes(2)
 await act(async()=>{finishOld();await settle()})
 expect((submit() as HTMLButtonElement).disabled).toBe(true);expect(state.success).not.toHaveBeenCalled();expect(state.back).not.toHaveBeenCalled()
 await act(async()=>{finishNew();await settle()})
 expect(state.success).toHaveBeenCalledOnce();expect(state.back).toHaveBeenCalledOnce()
})


const activity = vi.hoisted(() => ({ active: true, epoch: 0 }))
vi.mock('@/components/league/draft-room/useDraftActivity', () => { const gate = {
    canRead: () => activity.active, canAct: () => activity.active,
    capture: () => activity.epoch, isCurrent: (epoch: number) => activity.active && epoch === activity.epoch,
    markReady: () => {}, blockActions: () => {},
}; const noOwner = () => false
return { useDraftActivity: (owner: string | null) => ({ ...gate, canRead: owner ? gate.canRead : noOwner, epoch: activity.epoch, ready: activity.active }) } })
beforeEach(() => { activity.active = true; activity.epoch = 0 })

it('defers claim reads while inactive and reloads once on return', async () => {
    await act(async () => screen.unmount())
    state.player.mockClear(); activity.active = false
    await act(async () => { screen = mount(render()) })
    expect(state.player).not.toHaveBeenCalled()
    activity.active = true; activity.epoch += 1
    await act(async () => screen.rerender(render()))
    expect(state.player).toHaveBeenCalledTimes(1)
})

it('does not submit a claim after membership is removed before the click', async () => {
    state.members.mockResolvedValue([])
    await act(async () => fireEvent.click(submit()))
    expect(state.claim).not.toHaveBeenCalled()
})
it.each(['background', 'closed'])('still submits once when the form is left for %s while fresh authority is in flight', async left => {
    let finish!: (value: { id: string; user_id: string }[]) => void
    state.members.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    await act(async () => { fireEvent.click(submit()) })
    activity.active = false; activity.epoch += 1
    await act(async () => left === 'closed' ? screen.unmount() : screen.rerender(render()))
    await act(async () => { finish([{id:'member-a',user_id:'a'}]);await settle() })
    expect(state.claim).toHaveBeenCalledOnce()
})
it('sends a claim once when the person returns to the form before it was sent', async () => {
    const members = Promise.withResolvers<{ id: string; user_id: string }[]>()
    state.members.mockReturnValueOnce(members.promise)
    await act(async () => { fireEvent.click(submit()) })
    await act(async () => { screen.unmount(); screen = mount(render()) })
    expect((submit() as HTMLButtonElement).disabled).toBe(true)
    expect(submit().textContent).toBe('Sending…')
    await act(async () => { fireEvent.click(submit()) })
    await act(async () => { members.resolve([{ id: 'member-a', user_id: 'a' }]); await settle() })
    expect(state.claim).toHaveBeenCalledOnce()
    expect(state.success).toHaveBeenCalledOnce()
    expect(showAlert).not.toHaveBeenCalled()
    expect(state.back).toHaveBeenCalledOnce()
})
it('says once that a claim was not sent when the check before it takes too long, and never sends it later', async () => {
    vi.useFakeTimers()
    try {
        const members = Promise.withResolvers<{ id: string; user_id: string }[]>()
        state.members.mockReturnValueOnce(members.promise)
        await act(async () => { fireEvent.click(submit()) })
        await act(async () => { await vi.advanceTimersByTimeAsync(7 * 60_000) })
        await act(async () => { members.resolve([{ id: 'member-a', user_id: 'a' }]); await vi.advanceTimersByTimeAsync(1_000) })
        expect(vi.mocked(showAlert).mock.calls).toEqual([[expect.any(String), expect.stringContaining('nothing was sent')]])
        expect([state.claim.mock.calls.length, state.report.mock.calls.length, state.success.mock.calls.length]).toEqual([0, 0, 0])
    } finally { vi.useRealTimers() }
})

it('keeps the saved claim visible while a remount revalidates', async () => {
    await act(async () => screen.unmount())
    state.player.mockReturnValue(new Promise(() => {}))
    await act(async () => { screen = mount(render()) })
    expect(findAllMocks(screen.baseElement, 'LoadingState')).toHaveLength(0)
    expect(textHosts(screen.baseElement).some(node => node.textContent === 'Claim target')).toBe(true)
    expect(elements(screen.baseElement).filter(node => node.getAttribute('aria-busy') === 'true')).toHaveLength(1)
})
it('shows a way back instead of waiting for a playerless claim URL', async () => {
    await act(async () => screen.unmount())
    clearPersistentCaches()
    state.player.mockClear()
    state.playerId = ''
    await act(async () => { screen = mount(render()) })
    expect(screen.baseElement.querySelector('[aria-busy=true]')).toBeNull()
    expect(findMock(screen.baseElement, 'EmptyState').props.message).toBe("Couldn't load this player")
    expect(screen.queryByLabelText('Retry FAAB balance')).toBeNull()
    expect(state.player).not.toHaveBeenCalled()
    findMock(screen.baseElement, 'Header').props.onBack()
    expect(state.back).toHaveBeenCalledOnce()
})
it('shows a retry after the first claim read fails and recovers without leaving the page', async () => {
    await act(async () => screen.unmount())
    clearPersistentCaches()
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    state.player.mockRejectedValue(new Error('offline'))
    await act(async () => { screen = mount(render()) })
    expect(findAllMocks(screen.baseElement, 'LoadingState')).toHaveLength(0)
    const retry = [...screen.baseElement.querySelectorAll<HTMLElement>('button')].find(node => node.getAttribute('aria-label') === 'Retry waiver claim load')!
    expect(retry).toBeDefined()
    state.player.mockResolvedValue({ id: 'target', display_name: 'Claim target', nba_team: 'BOS', eligible_positions: ['PG'] })
    await act(async () => fireEvent.click(retry))
    expect(textHosts(screen.baseElement).some(node => node.textContent === 'Claim target')).toBe(true)
    error.mockRestore()
})
