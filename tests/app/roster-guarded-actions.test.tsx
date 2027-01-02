// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import RosterScreen from '@/components/screens/tabs/roster'
import { rosterPlayer } from '@/tests/helpers/fixtures'
import type { RosterPlayer } from '@/lib/roster'
import LineupScreen from '@/components/screens/modals/lineup'
import type { LineupPlayer } from '@/lib/lineup'
import ClaimPlayerScreen from '@/components/screens/modals/claim-player'

const fixture = vi.hoisted(() => ({
    width: 390,
    requested: undefined as string | undefined,
    rows: [] as RosterPlayer[],
    league: { id: 'league', roster_size: 2, ir_slots: 1, taxi_slots: 1, status: 'active' },
    read: vi.fn(),
}))
vi.mock('@/lib/navigation', () => ({
    useRouter: () => ({ push: vi.fn(), setParams: vi.fn() }),
    useIsFocused: () => true,
    useLocalSearchParams: () => ({ playerId: fixture.requested }),
}))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'user' } }) }))
vi.mock('@/contexts/league-context', () => ({
    useLeagueContext: () => ({
        current: { id: 'member' },
        currentLeague: fixture.league,
        online: true,
    }),
}))
vi.mock('@/hooks/use-online-status', () => ({ useOnlineStatus: () => true }))
vi.mock('@/hooks/use-draft-room-launcher', () => ({
    useDraftRoomLauncher: () => ({ openDraftRoom: vi.fn() }),
}))
vi.mock('@/hooks/use-player-field', () => ({ usePlayerField: () => null }))
vi.mock('@/lib/window-dimensions', () => ({
    useWindowDimensions: () => ({ width: fixture.width, height: 844 }),
}))
vi.mock('@/lib/supabase', () => ({
    supabase: {},
    readStoredAuthState: () => ({ session: { user: { id: 'user' } } }),
}))
vi.mock('@/lib/cache/screen-cache', () => ({
    readScreenView: fixture.read,
    cachedScreenView: () => ({ dirty: true }),
    subscribeScreenView: (_scope: unknown, notify: () => void) => {
        lineup.listeners.add(notify)
        return () => {
            lineup.listeners.delete(notify)
        }
    },
}))
vi.mock('@/hooks/use-screen-view', () => ({
    useScreenView: () => ({
        data: {
            roster: fixture.rows,
            picks: [],
            claims: [],
            avgMap: {},
            avgStatsMap: {},
            slotPlan: { slots: [{ slotType: 'PG', slotCount: 1 }], assignments: { first: 'PG' } },
        },
        refresh: vi.fn(),
    }),
}))

const row = (id: string, lineupPin: RosterPlayer['lineupPin'] = null) => ({
    ...rosterPlayer({ id: `row-${id}` }),
    players: { ...rosterPlayer().players, id, display_name: id, lineupPin },
})

beforeEach(() => {
    vi.clearAllMocks()
    fixture.width = 390
    fixture.requested = undefined
    fixture.rows = []
    fixture.read.mockResolvedValue(undefined)
})
afterEach(() => {
    cleanup()
    vi.useRealTimers()
})

it.each([390, 1440])('shows the pins from the roster player details at width %s', (width) => {
    fixture.width = width
    fixture.rows = [row('first', 'start'), row('second', 'bench')]
    const view = render(<RosterScreen />)
    const pin = (id: string, role: string) =>
        within(screen.getByLabelText(`Open ${id}`)).queryByLabelText(`Pinned to ${role}`)
    expect(pin('first', 'start')).not.toBeNull()
    expect(pin('second', 'bench')).not.toBeNull()
    fixture.rows = [row('first'), row('second')]
    view.rerender(<RosterScreen />)
    expect(screen.queryByLabelText(/Pinned to/)).toBeNull()
})

const lineup = vi.hoisted(() => ({
    listeners: new Set<() => void>(),
    move: vi.fn(),
}))
vi.mock('@/lib/session-cache-registry', () => ({
    sessionOwner: () => 'user',
    sessionGeneration: () => 1,
    onSessionCachesCleared: vi.fn(),
}))
vi.mock('@/lib/lineup', async () => ({
    ...(await import('@/lib/lineup/movePlan')),
    setPlayerSlotMoves: lineup.move,
}))
vi.mock('@/lib/lineup/snapshot', () => ({
    readLineupSnapshot: () => null,
    saveLineupSnapshot: vi.fn(),
}))
vi.mock('@/hooks/use-auto-ir-notices', () => ({
    useAutoIrNotices: () => ({ notices: [], refresh: vi.fn() }),
}))

function player(id: string, nbaTeam: string): LineupPlayer {
    return {
        playerId: id,
        rosterPlayerId: `row-${id}`,
        displayName: id,
        position: 'PG',
        eligiblePositions: ['PG'],
        nbaTeam,
        nbaId: null,
        injuryStatus: null,
    }
}
function lineupView(
    starter: LineupPlayer | null,
    bench: LineupPlayer[],
    startedTeams: string[] = [],
) {
    // The league date and the move cutoff must refer to the same day, even late at night.
    vi.setSystemTime(new Date('2026-11-10T17:00:00Z'))
    fixture.read.mockImplementation(async ({ params: { date } }) => ({
        date,
        context: { seasonId: 'season', weekNumber: 1, seasonYear: 2026, today: date },
        weekDays: [],
        starters: [
            { slotType: 'PG', player: starter },
            { slotType: 'G', player: null },
        ],
        bench,
        benchSlots: 2,
        ir: [],
        taxi: [],
        games: [],
        startedTeams,
    }))
}
const click = (label: string) =>
    act(async () => {
        fireEvent.click(screen.getByLabelText(label))
    })
const refreshLineup = () =>
    act(async () => {
        for (const notify of [...lineup.listeners]) notify()
    })

it.each(['starter', 'bench'])(
    'keeps Move usable for another player when the linked %s has started',
    async (kind) => {
        const locked = player('Locked', 'LAL'),
            free = player('Free', 'BOS')
        fixture.requested = locked.playerId
        lineupView(
            kind === 'starter' ? locked : null,
            kind === 'starter' ? [free] : [locked, free],
            ['LAL'],
        )
        await act(async () => {
            render(<LineupScreen />)
        })
        const row = screen.getByLabelText(`${kind === 'starter' ? 'PG' : 'Bench'} Locked`)
        expect(row.hasAttribute('disabled')).toBe(true)
        expect(row.getAttribute('aria-selected')).toBe('false')
        await click('Bench Free')
        await click('Empty G slot')
        expect(lineup.move).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({ memberId: 'member' }),
            [{ playerId: 'Free', slotType: 'G' }],
        )
    },
)

it('releases the linked player when their game starts during a refresh', async () => {
    const first = player('First', 'LAL')
    fixture.requested = first.playerId
    lineupView(null, [first])
    await act(async () => {
        render(<LineupScreen />)
    })
    expect(screen.getByLabelText('Bench First').getAttribute('aria-selected')).toBe('true')
    lineupView(null, [first], ['LAL'])
    await refreshLineup()
    expect(screen.getByLabelText('Bench First').getAttribute('aria-selected')).toBe('false')
    expect(screen.getByLabelText('Empty PG slot').hasAttribute('disabled')).toBe(false)
})

const pins = vi.hoisted(() => ({ save: vi.fn() }))
vi.mock('@/lib/lineup/pins', () => ({ setLineupPlayerPin: pins.save, optimizeLineupDate: vi.fn() }))

it('requires a fresh pin choice when the starter changes, even for players with the same name', async () => {
    const first = player('First', 'LAL'),
        second = { ...player('Second', 'BOS'), displayName: 'First' }
    lineupView(first, [])
    await act(async () => {
        render(<LineupScreen />)
    })
    await click('Lineup pin for First: Auto')
    expect(screen.getByRole('dialog').textContent).toContain('Pin First')
    lineupView(second, [])
    await refreshLineup()
    expect(screen.getByLabelText('PG First').textContent).toContain('BOS')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(pins.save).not.toHaveBeenCalled()
    await click('Lineup pin for First: Auto')
    await click('Pin First to start')
    expect(pins.save).toHaveBeenCalledExactlyOnceWith(
        'league',
        'Second',
        expect.any(String),
        'start',
    )
})

const actions = vi.hoisted(() => ({
    lock: vi.fn(),
    confirm: vi.fn(),
    alert: vi.fn(),
    ir: vi.fn(),
    taxi: vi.fn(),
    overflow: vi.fn(),
}))
vi.mock('@/lib/roster-locks', () => ({ getRosterStatusChangeLockMessage: actions.lock }))
vi.mock('@/lib/alert', () => ({ confirmAction: actions.confirm, showAlert: actions.alert }))
vi.mock('@/lib/roster', async (original) => ({
    ...(await original<typeof import('@/lib/roster')>()),
    getRoster: async () => fixture.rows,
    toggleIR: actions.ir,
    toggleTaxi: actions.taxi,
    activateRosterPlayerWithOverflow: actions.overflow,
}))
const reserve = (source: 'ir' | 'taxi') => {
    const item = row('Reserve')
    return {
        ...item,
        is_on_ir: source === 'ir',
        is_on_taxi: source === 'taxi',
        players: { ...item.players, injury_status: source === 'ir' ? 'Out' : null },
    }
}
const confirm = () => actions.confirm.mock.calls[0][2]() as Promise<void>
beforeEach(() => {
    actions.lock.mockReset().mockResolvedValue(null)
})

it.each(['ir', 'taxi'] as const)(
    'reports a failed %s lock lookup without moving, then allows a retry',
    async (source) => {
        fixture.rows = [reserve(source)]
        actions.lock.mockRejectedValueOnce(new Error('Cannot check the game lock'))
        render(<RosterScreen />)
        await click('Activate Reserve')
        expect(actions.alert).toHaveBeenCalledExactlyOnceWith('Error', 'Cannot check the game lock')
        expect(actions.confirm).not.toHaveBeenCalled()
        expect(actions.ir).not.toHaveBeenCalled()
        expect(actions.taxi).not.toHaveBeenCalled()
        await click('Activate Reserve')
        await act(confirm)
        expect(actions[source]).toHaveBeenCalledExactlyOnceWith('row-Reserve', false)
    },
)

it.each(['ir', 'taxi'] as const)('moves a player off %s once when the person leaves, returns and tries again', async (source) => {
    fixture.rows = [reserve(source)]
    const saved = Promise.withResolvers<void>()
    actions[source].mockReturnValueOnce(saved.promise)
    const first = render(<RosterScreen />)
    await click('Activate Reserve')
    await act(async () => { void confirm() })
    first.unmount()
    render(<RosterScreen />)
    expect(screen.getByLabelText('Activate Reserve').hasAttribute('disabled')).toBe(true)
    await click('Activate Reserve')
    expect(actions.confirm).toHaveBeenCalledOnce()
    await act(async () => saved.resolve())
    expect(screen.getByLabelText('Activate Reserve').hasAttribute('disabled')).toBe(false)
    expect(actions[source]).toHaveBeenCalledOnce()
})

it.each(['ir', 'taxi'] as const)('asks once after a double tap on a player on %s', async (source) => {
    fixture.rows = [reserve(source)]
    const lock = Promise.withResolvers<null>()
    actions.lock.mockReturnValue(lock.promise)
    render(<RosterScreen />)
    await click('Activate Reserve')
    await click('Activate Reserve')
    await act(async () => lock.resolve(null))
    expect(actions.confirm).toHaveBeenCalledOnce()
})

it.each(['choosing', 'confirming', 'checking the lock'])(
    'abandons an overflow drop when space opens while %s',
    async (step) => {
        const chosen = row('Chosen'),
            taxi = reserve('taxi')
        fixture.rows = [chosen, row('Other'), taxi]
        const view = render(<RosterScreen />)
        await click('Activate Reserve')
        expect(screen.getByLabelText('Drop Chosen').hasAttribute('disabled')).toBe(false)
        if (step !== 'choosing') await click('Drop Chosen')
        const lock = Promise.withResolvers<null>()
        let saving: Promise<void> | undefined
        if (step === 'checking the lock') {
            actions.lock.mockReturnValueOnce(lock.promise)
            await act(async () => {
                saving = confirm()
            })
            expect(actions.lock).toHaveBeenCalledTimes(2)
            expect(actions.lock).toHaveBeenLastCalledWith(expect.objectContaining(chosen))
        }
        fixture.rows = [chosen, taxi]
        view.rerender(<RosterScreen />)
        if (step === 'confirming') await act(confirm)
        if (saving)
            await act(async () => {
                lock.resolve(null)
                await saving
            })
        expect(actions.overflow).not.toHaveBeenCalled()
        expect(screen.queryByLabelText('Drop Chosen')).toBeNull()
        expect(actions.alert).toHaveBeenCalledOnce()
        actions.confirm.mockClear()
        await click('Activate Reserve')
        await act(confirm)
        expect(actions.taxi).toHaveBeenCalledExactlyOnceWith('row-Reserve', false)
    },
)

it.each(['Chosen', 'Reserve'])(
    'does not drop when %s becomes reserved during the final lock lookup',
    async (name) => {
        const active = row('Chosen'),
            ir = reserve('ir')
        fixture.rows = [active, row('Other'), ir]
        const view = render(<RosterScreen />)
        await click('Activate Reserve')
        await click('Drop Chosen')
        const lock = Promise.withResolvers<null>()
        actions.lock.mockReturnValueOnce(lock.promise)
        let saving!: Promise<void>
        await act(async () => {
            saving = confirm()
        })
        fixture.rows = fixture.rows.map((item) =>
            item.players.id !== name
                ? item
                : {
                      ...item,
                      assetLocks: [
                          {
                              assetKind: 'player',
                              assetId: name,
                              sourceKind: 'trade',
                              sourceId: 'trade',
                              reason: 'Locked by trade',
                          },
                      ],
                  },
        )
        view.rerender(<RosterScreen />)
        await act(async () => {
            lock.resolve(null)
            await saving
        })
        expect(actions.overflow).not.toHaveBeenCalled()
        expect(actions.alert).toHaveBeenCalledOnce()
    },
)

const claim = vi.hoisted(() => ({ check: vi.fn(), undo: vi.fn() }))
vi.mock('@/lib/waivers', async (original) => ({
    ...(await original<typeof import('@/lib/waivers')>()),
    checkRosterHold: claim.check,
}))
vi.mock('@/lib/trades', () => ({ undoTradeAcceptance: claim.undo }))

it.each(['succeeds', 'fails'])(
    'rechecks the latest drop when Undo %s after a claim edit',
    async (outcome) => {
        fixture.requested = 'target'
        fixture.read.mockResolvedValue({
            context: { seasonId: 'season' },
            player: row('target').players,
            roster: [row('Chosen')],
            members: [{ id: 'member', user_id: 'user' }],
            claims: [],
            priority: 1,
            transactionState: null,
            clearsAt: null,
            taxiExitIds: [],
        })
        const conflict = {
            tradeId: 'trade',
            version: 1,
            partnerTeamNames: ['Blue'],
            canWithdraw: true,
            message: 'Blue needs the spot',
        }
        const other = {
            ...conflict,
            tradeId: 'other',
            partnerTeamNames: ['Gold'],
            message: 'Gold needs the spot',
        }
        claim.check.mockImplementation(async (_member, options) =>
            options.dropPlayerIds.length ? [] : [conflict, other],
        )
        const undo = Promise.withResolvers<void>()
        claim.undo.mockReturnValueOnce(undo.promise)
        await act(async () => {
            render(<ClaimPlayerScreen />)
        })
        const submit = () => screen.getByLabelText('Submit waiver claim').hasAttribute('disabled')
        expect(submit()).toBe(true)
        await click('Undo acceptance of the trade with Blue')
        let pending!: Promise<void>
        await act(async () => {
            pending = confirm()
        })
        await vi.dynamicImportSettled()
        expect(claim.undo).toHaveBeenCalledOnce()
        await click('Select Chosen to drop')
        expect(submit()).toBe(false)
        claim.check.mockClear()
        await act(async () => {
            if (outcome === 'succeeds') undo.resolve()
            else undo.reject(new Error('Undo failed'))
            await pending
        })
        expect(claim.check).toHaveBeenCalledExactlyOnceWith(
            'member',
            expect.objectContaining({ dropPlayerIds: ['Chosen'] }),
        )
        expect(screen.queryByText(other.message)).toBeNull()
        expect(submit()).toBe(false)
    },
)
