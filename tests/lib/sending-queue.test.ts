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
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs() })

const send = (target: string, act: () => Promise<unknown>, requestId?: string) =>
    app.sendOne(LOCK, { target, action: `change ${target}` }, write => write(act, { requestId }).then(settled, settled))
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

it('stops an action with more to send when its first part waits in the queue', async () => {
    device.onLine = false
    const { toggleIR } = await roster()
    const second = vi.fn(async () => {})
    let told = ''
    await expect(app.sendOne(LOCK, { target: 'row+player', action: 'move a player to IR and add another' }, async write => {
        try {
            await write(() => toggleIR('row', true), { more: true })
            await write(second)
        } catch (error) { told = (error as Error).message }
    })).resolves.toBe('waiting')
    expect(told).toBe(QUEUED)
    device.onLine = true
    await app.replayMutations()
    expect(app.pendingMutations()).toEqual([])
    expect(second).not.toHaveBeenCalled()
})

// One goes straight to the database and the other through the app's API, which each had their own reading of an answer.
const paths = { database: writers.dropPlayer, API: writers.cancelWaiverClaim }
const answers = (...list: (() => Response | Promise<Response>)[]) => {
    const reply = vi.fn<typeof fetch>(async () => (list.length > 1 ? list.shift()! : list[0])())
    vi.stubGlobal('fetch', reply)
    // The screens' own reads after it do not count.
    return () => reply.mock.calls.filter(([input]) => /cancel|drop_player/.test(String(input))).length
}
const after = (ms: number, answer: () => Response) => () => new Promise<Response>(resolve => { setTimeout(() => resolve(answer()), ms) })
const ok = () => Response.json({ ok: true })
const outcomeOf = async (act: () => Promise<unknown>) => {
    const { UnconfirmedError } = await import('@/lib/shared/errors')
    const ended = { as: 'sending' }
    void send('this', act).catch(() => {})
    settled.mockImplementationOnce((result?: unknown) => {
        ended.as = result instanceof UnconfirmedError ? 'unconfirmed' : (result as { message?: string } | undefined)?.message ?? 'saved'
    })
    return ended
}

it.each(Object.keys(paths).flatMap(path => ([
    [path, 408, { message: 'Request timeout' }], [path, 429, { message: 'Too many requests' }],
    [path, 500, { code: '57014', message: 'canceling statement due to statement timeout' }],
    [path, 503, { code: 'WORKER_LIMIT', message: 'Function failed due to not having enough compute resources' }],
    [path, 504, { message: 'upstream request timeout' }],
] as const)))('does not call a change sent to the %s refused after a %i answer of %j', async (path, status, body) => {
    answers(() => Response.json(body, { status }))
    const ended = await outcomeOf(await paths[path as keyof typeof paths](''))
    await vi.waitFor(() => expect(ended.as).toBe('unconfirmed'))
})

it.each([
    ['database', 409, 'PT409', 'This offer changed.'], ['API', 409, 'PT409', 'This offer changed.'],
    ['database', 500, 'P0002', 'Could not drop player — you may not have permission or they are no longer on your roster.'],
] as const)('gives the reason of a change the %s refused with %i %s', async (path, status, code, message) => {
    answers(() => Response.json({ code, message }, { status }))
    const ended = await outcomeOf(await paths[path](''))
    await vi.waitFor(() => expect(ended.as).toBe(message))
})

it.each(['database', 'API'] as const)('gives each try of a change sent to the %s its own time', async path => {
    vi.useFakeTimers()
    const sends = answers(after(26_000, () => Response.json({ message: 'busy' }, { status: 503 })), after(6_000, ok))
    const ended = await outcomeOf(await paths[path](''))
    await vi.advanceTimersByTimeAsync(31_000)
    expect(ended.as).toBe('sending')
    await vi.advanceTimersByTimeAsync(2_000)
    expect([ended.as, sends()]).toEqual(['saved', 2])
})

it.each(['database', 'API'] as const)('lets an answer from the %s arrive after the device slept', async path => {
    vi.useFakeTimers()
    const sends = answers(after(31_000, ok))
    const ended = await outcomeOf(await paths[path](''))
    await vi.advanceTimersByTimeAsync(0)
    vi.setSystemTime(Date.now() + 35_000)
    await vi.advanceTimersByTimeAsync(31_000)
    expect([ended.as, sends()]).toEqual(['saved', 1])
})

it('waits longer for a season job than for one tap', async () => {
    vi.useFakeTimers()
    const { apiPost } = await import('@/lib/shared/api')
    answers(after(100_000, ok))
    const jobs = ['/sync/matchups', '/league/advance-season', '/league/lineup/auto-set-season', '/trades/trade/withdraw']
        .map(path => apiPost(path, { leagueId: 'league' }).then(() => 'done', () => 'unanswered'))
    await vi.advanceTimersByTimeAsync(101_000)
    await expect(Promise.all(jobs)).resolves.toEqual(['done', 'done', 'done', 'unanswered'])
})
