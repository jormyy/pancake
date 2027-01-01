// @vitest-environment happy-dom
import { act, fireEvent, render, screen } from '@testing-library/react'
import { Activity } from 'react'
import { MemoryRouter } from 'react-router'
import { beforeEach, expect, it, vi } from 'vitest'
import Claim from '@/components/screens/modals/claim-player'
import Roster from '@/components/screens/tabs/roster'
import Trades from '@/components/screens/tabs/trades'
import { FeedbackProvider } from '@/components/ui/feedback'
import type { ScreenScope } from '@/lib/cache/screen-cache'
import { setTeamInView } from '@/lib/decision'
import { isPwaUpdateHeld } from '@/lib/pwa-update-guard'
import type { RosterPlayer } from '@/lib/roster'
import { setSessionOwner } from '@/lib/session-cache-registry'
import { memberTransactionState, playerRow, rosterPlayer } from '@/tests/helpers/fixtures'

const source = vi.hoisted(() => ({
    roster: vi.fn(),
    drop: vi.fn(),
    view: vi.fn(),
    refresh: vi.fn(),
    league: vi.fn(),
    claim: vi.fn(),
    tradeError: vi.fn(),
}))
vi.mock('@/lib/supabase', () => ({ supabase: {} }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'user' } }) }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: source.league }))
vi.mock('@/hooks/use-draft-room-launcher', () => ({ useDraftRoomLauncher: () => ({}) }))
vi.mock('@/hooks/use-trade-window', () => ({ useTradeWindow: () => ({ tradingClosed: false }) }))
vi.mock('@/hooks/use-screen-view', () => ({
    useScreenView: (scope: unknown) => (scope ? source.view() : {}),
}))
vi.mock('@/lib/cache/screen-cache', async (original) => ({
    ...(await original<object>()),
    // Roster can prefetch Lineup after it unmounts. That read must not count as a claim refresh.
    readScreenView: (scope: ScreenScope, options?: { force?: boolean }) =>
        scope.screen === 'claim-editor' ? source.claim(options) : Promise.resolve({}),
}))
vi.mock('@/lib/waivers', async (original) => ({
    ...(await original<object>()),
    checkRosterHold: async () => [],
}))
vi.mock('@/lib/roster', async (original) => ({
    ...(await original<object>()),
    getRoster: source.roster,
    dropPlayer: source.drop,
}))
vi.mock('@/hooks/use-trades-feed', () => ({
    useTradesFeed: () => ({ trades: [], hasData: true, refresh: source.refresh }),
}))
vi.mock('@/hooks/use-trade-history-feed', () => ({ useTradeHistoryFeed: () => ({ trades: [] }) }))
vi.mock('@/hooks/use-trade-block', () => ({
    useTradeBlock: () => ({ items: [], roster: [], picks: [] }),
}))
vi.mock('@/hooks/use-pending-trade-count', () => ({ usePendingTradeCount: () => 0 }))
vi.mock('@/hooks/use-roster-hold-ready', () => ({ useRosterHoldReady: () => true }))
vi.mock('@/hooks/use-trade-actions', () => ({
    useTradeActions: ({
        onRosterError,
    }: {
        onRosterError: (error: unknown) => Promise<boolean>
    }) => {
        source.tradeError.mockImplementation(onRosterError)
        return { busyTradeId: null }
    },
}))

const [alex, jordan, sam] = ['Alex', 'Jordan', 'Sam'].map((name) =>
    rosterPlayer({
        id: `row-${name}`,
        players: { ...rosterPlayer().players, id: name, display_name: name },
    }),
)
const current = { id: 'member', user_id: 'user', team_name: 'Comets', role: 'manager' }
const league = { id: 'league', roster_size: 1, ir_slots: 1, taxi_slots: 1, status: 'active' }
const context = { current, memberships: [current], currentLeague: league, online: true }
const saved = (roster: RosterPlayer[]) => ({
    context: { seasonId: 'season' },
    roster,
    claims: [],
    picks: [],
    avgMap: {},
    avgStatsMap: {},
    slotPlan: { slots: [], assignments: {} },
    taxiExitIds: [],
    members: [current],
    player: playerRow({ id: 'new' }),
    priority: 1,
    transactionState: memberTransactionState(),
})
let stored: RosterPlayer[]
let writes: string[]
function commit(id: string) {
    writes.push(id)
    stored = stored.filter((row) => row.id !== id)
}
beforeEach(() => {
    vi.resetAllMocks()
    setSessionOwner('user')
    stored = [alex, jordan]
    writes = []
    source.league.mockReturnValue(context)
    source.roster.mockImplementation(async () => stored)
    source.drop.mockImplementation(async (id) => commit(id))
    source.refresh.mockResolvedValue(false)
    source.view.mockReturnValue({ data: saved(stored), refresh: source.refresh })
    source.claim.mockResolvedValue(saved(stored))
})
const click = (label: string) =>
    act(async () => {
        fireEvent.click(screen.getByLabelText(label))
    })
const tree = (Screen: typeof Roster, left?: 'tab' | 'back') => (
    <MemoryRouter
        initialEntries={[
            Screen === Roster
                ? '/roster'
                : Screen === Trades
                  ? '/trades'
                  : '/claim-player?playerId=new',
        ]}
    >
        <FeedbackProvider>
            {left === 'back' ? null : (
                <Activity mode={left === 'tab' ? 'hidden' : 'visible'}>
                    <Screen />
                </Activity>
            )}
        </FeedbackProvider>
    </MemoryRouter>
)
const screens = { claim: Claim, trades: Trades, roster: Roster }
async function open(path: keyof typeof screens) {
    let view!: ReturnType<typeof render>
    await act(async () => {
        view = render(tree(screens[path]))
    })
    if (path === 'claim') await click('Submit waiver claim')
    if (path === 'trades')
        await act(async () => {
            await source.tradeError({ code: 'PA005', message: 'Check your roster.' })
        })
    return view
}

const exits = (['claim', 'trades', 'roster'] as const).flatMap((path) =>
    (['tab', 'back'] as const).map((left) => [path, left] as const),
)
const leaveDuringCheck = async (path: keyof typeof screens, left: 'tab' | 'back') => (await leave(path, left)).check
const leave = async (path: keyof typeof screens, left: 'tab' | 'back') => {
    const view = await open(path)
    await click('Drop Jordan')
    const check = Promise.withResolvers<RosterPlayer[]>()
    source.roster.mockReturnValueOnce(check.promise)
    await click('Drop')
    await act(async () => view.rerender(tree(screens[path], left)))
    expect(writes).toEqual([])
    return { check, view }
}

it.each(exits)('%s, left by %s: one place costs one player when the person returns and tries again', async (path, left) => {
    const { check, view } = await leave(path, left)
    await act(async () => view.rerender(tree(screens[path])))
    if (path === 'claim') await click('Submit waiver claim')
    if (path === 'trades') await act(async () => { await source.tradeError({ code: 'PA005', message: 'Check your roster.' }) })
    for (const name of ['Drop Jordan', 'Drop Alex']) {
        if (screen.queryByLabelText(name)) await click(name)
        if (screen.queryByRole('dialog', { name: /^Drop .*\?$/ })) await click('Drop')
    }
    await act(async () => check.resolve(stored))
    expect(writes).toEqual([jordan.id])
    expect(screen.queryByText(/Could not drop Jordan/)).toBeNull()
})

it.each(exits)('%s, left by %s: still sends the confirmed drop', async (path, left) => {
    const check = await leaveDuringCheck(path, left)
    await act(async () => check.resolve(stored))
    expect(writes).toEqual([jordan.id])
    expect(screen.queryByText(/Could not/)).toBeNull()
})

it.each(exits)('%s, left by %s: says why a confirmed drop was not sent', async (path, left) => {
    const check = await leaveDuringCheck(path, left)
    await act(async () => check.resolve([alex]))
    expect(writes).toEqual([])
    expect(screen.getByRole('alert').textContent).toContain('Could not drop Jordan')
    expect(screen.getByRole('alert').textContent).toContain('Your roster changed.')
})

it.each(exits)('%s, left by %s: says so when the last check fails', async (path, left) => {
    const check = await leaveDuringCheck(path, left)
    await act(async () => check.reject(new Error('Load failed')))
    expect(writes).toEqual([])
    expect(screen.getByRole('alert').textContent).toContain('Could not drop Jordan')
})

it.each(exits)('%s, left by %s: says so when the drop itself fails', async (path, left) => {
    source.drop.mockRejectedValueOnce(new Error('Jordan is in a trade.'))
    const check = await leaveDuringCheck(path, left)
    await act(async () => check.resolve(stored))
    expect(screen.getByRole('alert').textContent).toContain('Could not drop JordanJordan is in a trade.')
})

it.each(exits)('%s, left by %s: never drops for another league', async (path, left) => {
    setTeamInView('member')
    const check = await leaveDuringCheck(path, left)
    setTeamInView('other')
    await act(async () => check.resolve(stored))
    expect(writes).toEqual([])
    expect(screen.getByRole('alert').textContent).toContain('You switched leagues before it was sent.')
})

it.each(exits)('%s, left by %s: never drops for another account', async (path, left) => {
    const check = await leaveDuringCheck(path, left)
    setSessionOwner('someone else')
    await act(async () => check.resolve(stored))
    expect(writes).toEqual([])
    expect(screen.getByRole('alert').textContent).toContain('Your last change was not sent')
    expect(screen.getByRole('alert').textContent).not.toContain('Jordan')
})

it.each(['claim', 'trades', 'roster'] as const)(
    '%s: a lost drop reply cannot cost a second player',
    async (path) => {
        source.drop.mockImplementationOnce(async (id) => {
            commit(id)
            throw new Error('Connection lost')
        })
        await open(path)
        await click('Drop Jordan')
        expect(writes).toEqual([])
        expect(isPwaUpdateHeld()).toBe(true)
        await click('Drop')
        if (screen.queryByLabelText('Drop Alex')) {
            await click('Drop Alex')
            if (screen.queryByLabelText('Drop')) await click('Drop')
        }
        expect(writes).toEqual([jordan.id])
        expect(screen.queryByLabelText('Drop Alex')).toBeNull()
        expect(stored).toEqual([alex])
        expect(source.roster).toHaveBeenCalledWith('member', 'league')
    },
)

it.each(['claim', 'roster'] as const)(
    '%s: no destructive choices when the post-drop roster cannot load',
    async (path) => {
        await open(path)
        source.drop.mockImplementationOnce(async (id) => {
            commit(id)
            source.roster.mockRejectedValue(new Error('Read failed'))
        })
        await click('Drop Jordan')
        await click('Drop')
        expect(writes).toEqual([jordan.id])
        expect(screen.queryByLabelText('Drop Alex')).toBeNull()
        expect(screen.queryByLabelText('Drop Jordan')).toBeNull()
        expect(screen.queryByText(/1 over the limit/)).toBeNull()
        if (path === 'roster') {
            expect(screen.queryByText(/2\/1 active/)).toBeNull()
            expect(screen.queryByLabelText('Open Jordan')).toBeNull()
            source.roster.mockResolvedValue(stored)
            await click('Failed to load roster. Tap to retry.')
            expect(screen.getByLabelText('Open Alex')).toBeTruthy()
            expect(screen.queryByLabelText('Open Jordan')).toBeNull()
        }
    },
)

it.each(['claim', 'roster'] as const)(
    '%s: ignores an already corrected saved roster before offering drops',
    async (path) => {
        stored = [alex]
        await open(path)
        expect(screen.queryByLabelText('Drop Alex')).toBeNull()
        expect(screen.queryByText('Resolve roster')).toBeNull()
        expect(writes).toEqual([])
        if (path === 'claim') {
            expect(source.claim.mock.calls).toEqual([[{ force: true }], [{ force: true }]])
        }
    },
)

it.each(['claim', 'roster'] as const)(
    '%s: checks the specific problem again at confirmation',
    async (path) => {
        await open(path)
        await click('Drop Alex')
        stored = [alex]
        await click('Drop')
        expect(writes).toEqual([])
        expect(screen.queryByLabelText('Drop Alex')).toBeNull()
    },
)

it.each(['claim', 'roster'] as const)(
    '%s: allows a fresh retry and a second required drop, not a third',
    async (path) => {
        stored = [alex, jordan, sam]
        source.drop.mockRejectedValueOnce(new Error('Not saved'))
        await open(path)
        await click('Drop Jordan')
        await click('Drop')
        expect(writes).toEqual([])
        expect(screen.getByText('Not saved')).toBeTruthy()
        expect(screen.getByLabelText('Drop Sam')).toBeTruthy()
        await click('Drop Jordan')
        await click('Drop')
        expect(screen.queryByLabelText('Drop Jordan')).toBeNull()
        await click('Drop Sam')
        await click('Drop')
        expect(writes).toEqual([jordan.id, sam.id])
        expect(screen.queryByLabelText('Drop Alex')).toBeNull()
    },
)

it('keeps deliberate player-sheet drops separate from required trims', async () => {
    await open('roster')
    await click('Drop Jordan')
    await click('Drop')
    expect(screen.queryByLabelText('Drop Alex')).toBeNull()
    await click('Open Alex')
    await click('Drop Alex')
    await click('Cancel')
    expect(writes).toEqual([jordan.id])
    await click('Open Alex')
    await click('Drop Alex')
    await click('Drop')
    expect(writes).toEqual([jordan.id, alex.id])
    expect(isPwaUpdateHeld()).toBe(false)
})

it('discards an earlier Roster verification that arrives after a newer correction', async () => {
    const pending = Promise.withResolvers<RosterPlayer[]>()
    source.roster.mockReturnValueOnce(pending.promise)
    const view = render(tree(Roster))
    source.view.mockReturnValue({ data: saved([alex, sam]), refresh: source.refresh })
    stored = [alex]
    await act(async () => view.rerender(tree(Roster)))
    await act(async () => {
        pending.resolve([alex, jordan])
    })
    expect(screen.queryByLabelText('Drop Alex')).toBeNull()
    expect(screen.queryByLabelText('Open Jordan')).toBeNull()
    expect(source.roster).toHaveBeenCalledTimes(2)
})

it.each(['member', 'league', 'limits'])(
    'cancels the pending Roster drop when %s changes during verification',
    async (field) => {
        let view!: ReturnType<typeof render>
        await act(async () => {
            view = render(tree(Roster))
        })
        await click('Drop Jordan')
        const pending = Promise.withResolvers<RosterPlayer[]>()
        source.roster.mockReturnValueOnce(pending.promise)
        await click('Drop')
        source.league.mockReturnValue({
            ...context,
            current: field === 'member' ? { ...current, id: 'other' } : current,
            currentLeague:
                field === 'limits'
                    ? { ...league, roster_size: 2 }
                    : field === 'league'
                      ? { ...league, id: 'other' }
                      : league,
        })
        await act(async () => view.rerender(tree(Roster)))
        await act(async () => {
            pending.resolve(stored)
        })
        expect(writes).toEqual([])
    },
)

it('does not reopen the claim resolution from a delayed editor refresh after the drop', async () => {
    await open('claim')
    await click('Drop Jordan')
    await click('Drop')
    expect(source.claim.mock.calls).toEqual([[{ force: true }], [{ force: true }]])
    await click('Submit waiver claim')
    expect(screen.queryByText('Resolve roster')).toBeNull()
    expect(screen.queryByLabelText('Drop Alex')).toBeNull()
    expect(writes).toEqual([jordan.id])
})

it('checks a previously shown trim again before opening the Roster confirmation', async () => {
    await open('roster')
    stored = [alex]
    await click('Drop Alex')
    expect(screen.queryByLabelText('Drop')).toBeNull()
    expect(screen.queryByLabelText('Drop Alex')).toBeNull()
    expect(writes).toEqual([])
})

it.each(['claim', 'roster'] as const)(
    '%s: does not reuse a confirmation if the player moved but overflow remains',
    async (path) => {
        await open(path)
        await click('Drop Jordan')
        stored = [alex, sam, { ...jordan, is_on_ir: true }]
        await click('Drop')
        expect(writes).toEqual([])
        expect(screen.getByLabelText('Drop Sam')).toBeTruthy()
    },
)

it('holds the Trades decision through the final check and abandons it when the read fails', async () => {
    await open('trades')
    await click('Drop Jordan')
    const pending = Promise.withResolvers<RosterPlayer[]>()
    source.roster.mockReturnValueOnce(pending.promise)
    await click('Drop')
    const held = isPwaUpdateHeld()
    await act(async () => {
        pending.reject(new Error('Roster unavailable'))
    })
    expect(writes).toEqual([])
    expect(held).toBe(true)
    expect(isPwaUpdateHeld()).toBe(false)
    expect(screen.queryByLabelText('Drop Alex')).toBeNull()
})

it('keeps Refresh roster on Trades with only verified choices after a rejected drop', async () => {
    await open('trades')
    await click('Drop Jordan')
    source.drop.mockImplementationOnce(async () => {
        stored = [jordan, sam]
        throw new Error('Not saved')
    })
    await click('Drop')
    expect(writes).toEqual([])
    expect(screen.queryByLabelText('Drop Alex')).toBeNull()
    expect(screen.getByLabelText('Drop Sam')).toBeTruthy()
    stored = [sam]
    await act(async () => {
        fireEvent.click(screen.getByText('Refresh roster'))
    })
    expect(screen.queryByText('Resolve roster')).toBeNull()
})
