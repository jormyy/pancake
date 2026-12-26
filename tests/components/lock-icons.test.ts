// @vitest-environment happy-dom
import '../helpers/native-component-mocks'
import React from 'react'
import { act, render as mount, type RenderResult } from '@testing-library/react'
import { findByTestId, findAllByLabel, findByLabel, textHosts, pressables, press, a11yState } from '@/tests/helpers/dom-tree'
import { afterEach, expect, it, vi } from 'vitest'
import { PlayerRow } from '@/components/ui/PlayerRow'
import { Badge } from '@/components/ui/Badge'
import { LockedAssetNotice } from '@/components/roster/LockedAssetNotice'
import { RosterPlayerSheet } from '@/components/roster/RosterPlayerSheet'
import { RosterPickItem, RosterPlayerItem, TaxiPlayerItem } from '@/components/roster/RosterItems'
import { TradeAssetColumn } from '@/components/trades/TradeAssetColumn'
import { TradeRosterPlanEditor } from '@/components/trades/TradeRosterPlanEditor'
import { PicksBankList } from '@/components/league/LeaguePicksBank'
import { DropPlayerPickerModal } from '@/components/DropPlayerPickerModal'
import { PlayerHeader } from '@/components/player/PlayerHeader'
import { showAlert } from '@/lib/alert'
import { rosterPlayer, headerPlayer } from '../helpers/fixtures'
import type { AssetLock } from '@/lib/locked-assets'
import { storedDraftYear } from '@/lib/picks'
import { instanceOf, instancesOf } from '@/tests/helpers/component-spy'
vi.mock('@/components/ui/Badge', async importOriginal => {
    const original = await importOriginal<typeof import('@/components/ui/Badge')>()
    const { spyComponent } = await import('@/tests/helpers/component-spy')
    return { ...original, Badge: spyComponent('Badge', original.Badge) }
})
vi.mock('@/components/roster/LockedAssetNotice', async importOriginal => {
    const original = await importOriginal<typeof import('@/components/roster/LockedAssetNotice')>()
    const { spyComponent } = await import('@/tests/helpers/component-spy')
    return { ...original, LockedAssetNotice: spyComponent('LockedAssetNotice', original.LockedAssetNotice) }
})

const data = vi.hoisted(() => ({ locks: [] as AssetLock[] }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'user' } }) }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({ current: { id: 'me' }, currentLeague: { id: 'league' } }) }))
vi.mock('@/hooks/use-screen-view', () => ({ useScreenView: () => ({ data: { lockedAssets: data.locks, tradeLockedAssets: data.locks } }) }))
vi.mock('@/components/ui/Sheet', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Sheet: mockHost('Sheet') }) })
vi.mock('@/components/ui/ScreenStatusOverlay', () => ({ ScreenStatusScrollView: 'div' }))
vi.mock('@/components/ui/SegmentedControl', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ SegmentedControl: mockHost('SegmentedControl') }) })
vi.mock('@/components/ui/Page', () => ({ usePageMetrics: () => ({ padX: 16 }) }))
vi.mock('@/hooks/use-web-viewport', () => ({ useWebViewport: () => ({ viewportWidth: 390, viewportHeight: 844, compactLandscape: false }) }))

const trade: AssetLock = { assetKind: 'player', assetId: 'player-a', sourceKind: 'trade', sourceId: 'private-id', reason: 'Locked by trade private-id. Resolve the trade to change this asset.' }
const pickLock: AssetLock = { ...trade, assetKind: 'pick', assetId: 'pick' }
const locked = rosterPlayer({ assetLocks: [trade, { ...trade, sourceId: 'another-id' }] })
const pick = { kind: 'pick' as const, pickId: 'pick', seasonYear: storedDraftYear(2028), round: 1, originalTeamName: 'Team', assetLocks: [pickLock] }
const noop = vi.fn()
let screen: RenderResult
const render = async (node: React.ReactElement) => { await act(async () => { screen = mount(node) }) }
const check = (count = 1) => {
    expect(findAllByLabel(screen.baseElement, 'Locked by a pending trade')).toHaveLength(count)
    expect(screen.baseElement.textContent).not.toContain('private-id')
    expect(textHosts(screen.baseElement).some(node => node.textContent === 'Locked')).toBe(false)
}
afterEach(async () => { await act(async () => screen?.unmount()); vi.clearAllMocks(); data.locks = [] })

it('keeps one muted lock on the second line after the player details', async () => {
    await render(React.createElement(PlayerRow, { name: 'Player', team: 'LAL', positions: ['PG'], jerseyNumber: '3', yearsExp: 2, locks: locked.assetLocks }))
    const line = findByTestId(screen.baseElement, 'player-meta-line')
    const icon = line.findByType(LockedAssetNotice)
    expect(line.findAllByType(Badge)).toHaveLength(0)
    expect(textHosts(line)[0].textContent).toBe('LAL · PG · #3')
    expect(icon.parentElement).toBe(line)
    check()
})

it.each(['roster', 'taxi', 'roster pick', 'drop picker', 'review', 'player page', 'sheet'] as const)('renders one icon in the %s', async surface => {
    const nodes = {
        roster: React.createElement(RosterPlayerItem, { item: locked, slotType: 'BE', togglingId: null, taxiingId: null, droppingId: null, onClick: noop, onLongPress: noop, onToggleIR: noop }),
        taxi: React.createElement(TaxiPlayerItem, { item: locked, taxiingId: null, onClick: noop, onToggleTaxi: noop }),
        'roster pick': React.createElement(RosterPickItem, { pick, myTeamName: 'Team' }),
        'drop picker': React.createElement(DropPlayerPickerModal, { visible: true, title: 'Pick a drop', roster: [locked], dropping: null, onDrop: noop, onCancel: noop }),
        review: React.createElement(TradeRosterPlanEditor, { incoming: [], roster: [locked], value: { irPlayerIds: [], taxiPlayerIds: [], dropPlayerIds: [] }, onChange: noop, unavailableMoves: { 'player-a': trade.reason } }),
        'player page': React.createElement(PlayerHeader, { player: headerPlayer(), rosterStatus: { status: 'mine', rosterPlayerId: locked.id }, leagueActive: true, locks: locked.assetLocks, onDrop: noop }),
        sheet: React.createElement(RosterPlayerSheet, { player: locked, actions: [{ key: 'drop', label: 'Drop', icon: 'remove', onClick: noop }], onClose: noop }),
    }
    await render(nodes[surface])
    check()
})

it('preserves trade player and pick disabled states with independently pressable icons', async () => {
    data.locks = [trade, pickLock]
    await render(React.createElement(TradeAssetColumn, { memberId: 'me', roster: [locked], picks: [pick], avgMap: new Map(), avgStatsMap: new Map(), selectedPlayerIds: new Set<string>(), selectedPickIds: new Set<string>(), onTogglePlayer: noop, onTogglePick: noop, emptyText: '' }))
    check(2)
    for (const row of pressables(screen.baseElement).filter(row => /(?:for|to) trade$/.test(row.getAttribute('aria-label')))) expect((row as HTMLButtonElement).disabled).toBe(true)
    const icon = findAllByLabel(screen.baseElement, 'Locked by a pending trade')[0]
    expect(a11yState(icon)?.disabled).toBe(false)
    for (let parent = icon.parentElement; parent; parent = parent.parentElement) {
        if (parent.type === 'button' as React.ElementType) expect((parent as HTMLButtonElement).disabled).not.toBe(true)
    }
    await act(async () => await icon.props.onClick({ stopPropagation: noop }))
    expect(showAlert).toHaveBeenLastCalledWith('', 'Locked by a pending trade', 'info')
})

it('shows the league pick lock after its label', async () => {
    await render(React.createElement(PicksBankList, { picks: [{ id: 'pick', seasonYear: storedDraftYear(2028), round: 1, isUsed: false, originalOwnerMemberId: 'me', currentOwnerMemberId: 'me', originalTeamName: 'Team', currentTeamName: 'Team' }], myMemberId: 'me', locks: [pickLock] }))
    check()
    const icon = instanceOf('LockedAssetNotice')
    const label = icon.parentElement!.children[0] as import('react-test-renderer').HTMLElement
    expect(React.Children.toArray(label.textContent).join('')).toBe('2028 R1')
})

it('explains a disabled drop without invoking the destructive action', async () => {
    await render(React.createElement(RosterPlayerSheet, { player: locked, actions: [{ key: 'drop', label: 'Drop', icon: 'remove', onClick: noop }], onClose: noop }))
    expect((findByLabel(screen.baseElement, 'Drop') as HTMLButtonElement).disabled).toBe(true)
    await act(async () => await press(findByLabel(screen.baseElement, 'Explain unavailable Drop')))
    expect(noop).not.toHaveBeenCalled()
    expect(showAlert).toHaveBeenLastCalledWith('', 'Locked by a pending trade', 'info')
})

vi.mock('@/components/EmptyState', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ EmptyState: mockHost('EmptyState'), StatusEmptyState: mockHost('StatusEmptyState') }) })

vi.mock('@/lib/alert', () => ({ showAlert: vi.fn() }))

it.each(['start', 'bench', null] as const)('shows the today pin on compact Roster rows: %s', async pin => {
    await render(React.createElement(RosterPlayerItem, {
        item: { ...rosterPlayer(), lineupPin: pin }, slotType: 'BE', togglingId: null, taxiingId: null,
        droppingId: null, onClick: noop, onLongPress: noop, onToggleIR: noop,
    }))
    const labels = instancesOf('Badge').map(node => node.getAttribute('aria-label'))
    expect(labels.includes('Pinned to start')).toBe(pin === 'start')
    expect(labels.includes('Pinned to bench')).toBe(pin === 'bench')
})
