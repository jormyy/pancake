// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import RosterScreen from '@/components/screens/tabs/roster'
import { rosterPlayer } from '@/tests/helpers/fixtures'
import type { RosterPlayer } from '@/lib/roster'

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
vi.mock('@/lib/cache/screen-cache', () => ({ readScreenView: fixture.read }))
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
afterEach(cleanup)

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
