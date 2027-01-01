// @vitest-environment happy-dom
// A confirmed change that has to wait in the queue is held there, not by the screen that sent it. So every writer that can
// wait must hand over what it changes: that same thing stays closed, also after a reload, and everything else stays open.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Confirmed } from '@/lib/confirmed-action'
import { authSession, fixtureProject } from '../helpers/auth-session'

const device = { onLine: true }
const LOCK = 'roster:member'
const QUEUED = 'An earlier change is still pending. Try again once it is sent.'
const settled = vi.fn()

async function open() {
    vi.resetModules()
    const session = await import('@/lib/session-cache-registry')
    const queue = await import('@/lib/cache/mutation-queue')
    const sending = await import('@/lib/sending')
    const { supabase } = await import('@/lib/supabase')
    await import('@/lib/shared/api')
    session.setSessionOwner('Ava')
    await supabase.auth.stopAutoRefresh()
    await supabase.auth.getSession()
    return { ...queue, ...sending }
}
let app: Awaited<ReturnType<typeof open>>

beforeEach(async () => {
    device.onLine = true
    settled.mockClear()
    vi.stubEnv('EXPO_PUBLIC_SUPABASE_URL', fixtureProject)
    vi.stubEnv('EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'sb_publishable_fixture')
    vi.stubGlobal('BroadcastChannel', undefined)
    vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => device.onLine)
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ ok: true })))
    localStorage.setItem('sb-auth-fixture-auth-token', JSON.stringify({ ...authSession('Ava'), expires_in: 3600 }))
    app = await open()
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs() })

const send = (target: string, act: () => Promise<unknown>, requestId?: string) =>
    app.sendOne(LOCK, { target, action: `change ${target}` }, write => write(act, requestId).then(settled, settled))
const blocks = (target: string, place = false) => app.sendingBlocks(LOCK, { target, action: `change ${target}`, place })
const sure = <T extends string>(id: string) => id as Confirmed<T>

const waivers = () => import('@/lib/waivers')
const trades = () => import('@/lib/trades')
const roster = () => import('@/lib/roster')
const league = () => import('@/lib/league')
const offer = { offerPlayerIds: ['one'], requestPlayerIds: ['two'], offerPickIds: [], requestPickIds: [] }
const between = { participantMemberIds: ['member', 'other'], items: [] }
const day = { memberId: 'member', leagueId: 'league', seasonId: 'season', weekNumber: 1, gameDate: '2027-01-01' }

// What can wait in the queue, by the function a screen calls. `named` writers carry a request id of their own.
const writers: Record<string, (requestId: string) => Promise<() => Promise<unknown>>> = {
    submitWaiverClaim: async () => (await waivers()).submitWaiverClaim.bind(null, 'member', 'league', 'player'),
    editWaiverClaim: async () => (await waivers()).editWaiverClaim.bind(null, 'claim', 'member', { dropPlayerId: null }, 'league'),
    cancelWaiverClaim: async () => (await waivers()).cancelWaiverClaim.bind(null, sure<'cancel'>('claim'), 'member', 'league'),
    acceptTrade: async () => (await trades()).acceptTrade.bind(null, 'trade', 'member', 1),
    rejectTrade: async () => (await trades()).rejectTrade.bind(null, sure<'reject'>('trade'), 'member'),
    withdrawTrade: async () => (await trades()).withdrawTrade.bind(null, sure<'withdraw'>('trade'), 'member'),
    setTradeRosterPlan: async () => (await trades()).setTradeRosterPlan.bind(null, 'trade', 'member', { taxiPlayerIds: [], irPlayerIds: [], dropPlayerIds: [] }),
    setTradeTaxiDestinations: async () => (await trades()).setTradeTaxiDestinations.bind(null, 'trade', 'member', []),
    proposeTrade: async requestId => (await trades()).proposeTrade.bind(null, 'member', 'league', 'season', 'other', ['one'], ['two'], [], [], '', { requestId }),
    counterTrade: async requestId => (await trades()).counterTrade.bind(null, 'trade', 'member', { ...offer, requestId }),
    editTrade: async requestId => (await trades()).editTrade.bind(null, 'trade', 'member', { ...offer, requestId }),
    proposeMultiTeamTrade: async requestId => (await trades()).proposeMultiTeamTrade.bind(null, 'member', 'league', 'season', { ...between, requestId }),
    counterMultiTeamTrade: async requestId => (await trades()).counterMultiTeamTrade.bind(null, 'trade', 'member', { ...between, requestId }),
    editMultiTeamTrade: async requestId => (await trades()).editMultiTeamTrade.bind(null, 'trade', 'member', { ...between, requestId }),
    dropPlayer: async () => (await roster()).dropPlayer.bind(null, 'row'),
    toggleIR: async () => (await roster()).toggleIR.bind(null, 'row', true),
    toggleTaxi: async () => (await roster()).toggleTaxi.bind(null, 'row', false),
    addFreeAgent: async () => (await roster()).addFreeAgent.bind(null, 'member', 'league', 'player'),
    activateRosterPlayerWithOverflow: async () => (await roster()).activateRosterPlayerWithOverflow.bind(null, 'row', 'ir', 'other', 'drop'),
    activateRosterPlayerWithLineup: async () => (await roster()).activateRosterPlayerWithLineup.bind(null,
        { ...day, activateRosterPlayerId: 'row', activateSource: 'ir', slotType: 'PG' }),
    setPlayerSlotMoves: async () => (await import('@/lib/lineup')).setPlayerSlotMoves.bind(null, day, [{ playerId: 'player', slotType: 'PG' }]),
    createLeague: async () => (await league()).createLeague.bind(null, 'Ava', 'Maple', 'Owls'),
    joinLeague: async () => (await league()).joinLeague.bind(null, 'code', 'Ava', 'Owls'),
    updateLeagueConfiguration: async () => (await league()).updateLeagueConfiguration.bind(null, 'league', { future_pick_years: 3 }, null),
    adjustFaabBalance: async () => (await league()).adjustFaabBalance.bind(null, 'league', 'member', 5),
    overrideWeeklyAddCount: async () => (await league()).overrideWeeklyAddCount.bind(null, 'league', 'member', 1),
    publishLeagueAnnouncement: async requestId => (await import('@/lib/notification-preferences')).publishLeagueAnnouncement.bind(null, 'league', 'Hello', requestId),
    saveProfileNames: async () => (await import('@/lib/auth')).saveProfileNames.bind(null, 'Ava', 'Ava Maple'),
}

it.each(Object.keys(writers))('hands %s over to a blocked queue with what it changes', async name => {
    app.holdMutationReplay(true)
    for (const leagueId of [null, 'league']) void app.queueMutation({ accountId: 'Ava', leagueId, rowIds: [], path: '/earlier', body: '{}' }).catch(() => {})
    const requestId = crypto.randomUUID()
    await expect(send('this', await writers[name](requestId), requestId)).resolves.toBe('waiting')
    expect(app.pendingMutations().map(job => job.change)).toEqual([undefined, undefined, { lock: LOCK, target: 'this', action: 'change this' }])
    expect([blocks('this'), blocks('that'), blocks('that', true)]).toEqual([QUEUED, null, QUEUED])
    expect(settled).not.toHaveBeenCalled()
})

it('keeps a change that waits offline closed after a reload, and opens it once the change is sent', async () => {
    device.onLine = false
    const { cancelWaiverClaim } = await waivers()
    await expect(send('claim', () => cancelWaiverClaim(sure<'cancel'>('claim'), 'member', 'league'))).resolves.toBe('waiting')
    await expect(send('claim', () => cancelWaiverClaim(sure<'cancel'>('claim'), 'member', 'league'))).resolves.toBe('blocked')
    app.forgetSending()
    app = await open()
    // The app's notice reads the disk as soon as it opens.
    app.mutationSnapshot()
    expect([app.sendingTarget(LOCK), blocks('claim'), blocks('other claim')]).toEqual(['claim', QUEUED, null])
    device.onLine = true
    await app.replayMutations()
    expect([app.sendingTarget(LOCK), blocks('claim')]).toEqual([null, null])
})
