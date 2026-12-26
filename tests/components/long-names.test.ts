import '../helpers/native-component-mocks'
import React from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { TradeBlockListingRow } from '@/components/trades/TradeListRow'
import { StandingsTable } from '@/components/league/LeagueStandings'
import { PlayerSearchItem } from '@/components/PlayerSearchItem'
import type { TradeBlockItem } from '@/lib/trades'
import { playerRow } from '../helpers/fixtures'
import { findByLabel, findByTestId, hostParent, isOneLine } from '../helpers/host-tree'

vi.mock('@/components/trades/PendingTradeRosterPlan', () => ({ PendingTradeRosterPlan: () => null }))
vi.mock('@/components/trades/TradeCard', () => ({ TradeCard: 'TradeCard' }))
vi.mock('@/hooks/use-unsent-form-update', () => ({ useUnsentFormUpdate: () => undefined }))
vi.mock('@/hooks/use-jersey-number', () => ({ useJerseyNumber: () => null }))
vi.mock('@/hooks/use-league-timezone', () => ({ useLeagueTimezone: () => 'America/Los_Angeles' }))
vi.mock('@/lib/players', () => ({ getEligiblePositions: () => ['PG'] }))
vi.mock('@/lib/projections', () => ({ formatProjectionGame: () => null }))
vi.mock('@/components/ui', () => ({ usePageMetrics: () => ({ padX: 16, usableWidth: 343 }) }))
vi.mock('@/components/ui/ScreenStatusOverlay', () => ({ ScreenStatusScrollView: 'ScrollView' }))
vi.mock('@/components/EmptyState', () => ({ EmptyState: 'EmptyState', StatusEmptyState: 'StatusEmptyState' }))

const TEAM = 'Every kingdom needs its Castle and moat!'
const PLAYER = 'Giannis Antetokounmpo-Longername Jr. II'

let screen: ReactTestRenderer | null = null
afterEach(async () => {
    if (screen) await act(async () => { screen?.unmount() })
    screen = null
})

const textNode = (root: ReactTestInstance, text: string) =>
    root.findAll(node => (node.type === ('Text' as React.ElementType) || node.type === ('span' as React.ElementType)) && React.Children.toArray(node.props.children).join('') === text)[0]

async function render(element: React.ReactElement) {
    await act(async () => { screen = create(element) })
    return screen!.root
}

it('keeps the trade block name on one line beside Note and Remove', async () => {
    const listing: TradeBlockItem = {
        id: 'listing', memberId: 'me', teamName: TEAM, updatedAt: '', note: 'Looking for a first-round pick and a starter',
        asset: { kind: 'player', playerId: 'giannis', playerName: PLAYER, position: 'PF', nbaTeam: 'MIL' },
    }
    const root = await render(React.createElement(TradeBlockListingRow, {
        item: { _type: 'blockItem', item: listing }, myMemberId: 'me', blockBusyId: null, onRemove: vi.fn(), onSaveNote: vi.fn(),
    }))
    expect(isOneLine(textNode(root, PLAYER))).toBe(true)
    const note = findByLabel(root, `Edit trade block note for ${PLAYER}`)
    // A native button whose noteButton class keeps it from shrinking (tools/parity/cases/TradeLeaves.tsx shows the row).
    expect(note.type).toBe('button')
    expect(String(note.props.className).split(' ')).toContain('noteButton')
    const remove = findByLabel(root, `Remove ${PLAYER} from trade block`)
    expect(remove.type).toBe('button')
    expect(String(remove.props.className).split(' ')).toContain('blockAction')
})

it('keeps a standings team name on one line and its scores whole', async () => {
    const root = await render(React.createElement(StandingsTable, {
        standings: [{ memberId: 'a', teamName: TEAM, wins: 10, losses: 12, ties: 1, pointsFor: 1638.4, pointsAgainst: 1592.6, maxPointsFor: 1702.2 }],
        onSelectTeam: vi.fn(),
    }))
    // The teamName class shrinks the name beside its badge; the cell class keeps each score whole (tools/parity/cases/LeagueTables.tsx shows the row).
    const name = textNode(root, TEAM)
    expect(isOneLine(name)).toBe(true)
    expect(String(name.props.className).split(' ')).toContain('teamName')
    for (const value of ['1638', '10-12-1']) {
        const cell = textNode(root, value)
        expect(isOneLine(cell)).toBe(true)
        expect(String(cell.props.className).split(' ')).toContain('cell')
    }
})

it('keeps a player search name on one line beside a fixed Add button', async () => {
    const root = await render(React.createElement(PlayerSearchItem, {
        item: playerRow({ display_name: PLAYER }), currentMemberId: 'me', ownedMap: new Map(), waiverIds: new Set<string>(), isAdding: false,
        animate: false, onAdd: vi.fn(), onPress: vi.fn(),
    }))
    const name = findByTestId(root, 'player-name-line')
    expect(name.props.children).toBe(PLAYER)
    expect(isOneLine(name)).toBe(true)
    const add = root.findAllByProps({ accessibilityLabel: `Claim ${PLAYER}` })[0]
    // PlayerSearchItem.module.css keeps the action column from shrinking.
    expect(String(hostParent(add)!.props.className).split(' ')).toContain('actionCol')
})
