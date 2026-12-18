import '../helpers/native-component-mocks'
import React from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PicksBankList } from '@/components/league/LeaguePicksBank'
import { RosterPickItem } from '@/components/roster/RosterItems'
import { TradeAssetColumn } from '@/components/trades/TradeAssetColumn'
import { AssetList } from '@/components/trades/TradeCard'
import { TradeBlockListingRow, TradeBlockPickRow } from '@/components/trades/TradeListRow'
import { TradePickLabel } from '@/components/trades/TradePickLabel'
import { ParticipantTradePanel } from '@/components/trades/ParticipantTradePanel'
import { LeagueTradeHistory } from '@/components/league/LeagueTradeHistory'
import { LockedAssetNotice } from '@/components/roster/LockedAssetNotice'
import { TradeAnalysisSummary } from '@/components/trades/TradeAnalysisSummary'
import { tradeAnalysisPickLabel } from '@/lib/trade-pick-label'
import { colors, fontWeight } from '@/constants/tokens'
import { storedDraftYear } from '@/lib/picks'

vi.mock('@/components/trades/PendingTradeRosterPlan', () => ({ PendingTradeRosterPlan: () => null }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({ current: null, currentLeague: null }) }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: null }) }))
vi.mock('@/hooks/use-screen-view', () => ({ useScreenView: () => ({ data: null, loaded: false }) }))
vi.mock('@/components/EmptyState', () => ({ EmptyState: 'EmptyState', StatusEmptyState: 'StatusEmptyState' }))
vi.mock('@/components/ui/Button', () => ({ Button: 'Button' }))
vi.mock('expo-router', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('@/components/ui/ScreenStatusOverlay', () => ({ ScreenStatusScrollView: 'ScrollView' }))
vi.mock('@/components/ui/SegmentedControl', () => ({ SegmentedControl: 'SegmentedControl' }))
vi.mock('@/components/ui/Page', () => ({ usePageMetrics: () => ({ padX: 16 }) }))
vi.mock('@react-navigation/native', () => ({ useIsFocused: () => true }))
vi.mock('@/components/ui/Sheet', () => ({ Sheet: 'Sheet' }))
const viewport = vi.hoisted(() => ({ viewportWidth: 390, viewportHeight: 844, compactLandscape: false }))
vi.mock('@/hooks/use-web-viewport', () => ({ useWebViewport: () => viewport }))
let screen: ReactTestRenderer
const pick = { kind: 'pick' as const, id: 'pick', pickId: 'pick', seasonYear: storedDraftYear(2028), round: 1, originalTeamName: 'A', originalOwnerMemberId: 'a', currentTeamName: 'A', currentOwnerMemberId: 'a', isUsed: false }
const text = () => screen.root.findAllByType('Text' as React.ElementType).map(node => node.props.children).flat().join(' ')
afterEach(async () => {
    await act(async () => screen?.unmount())
    viewport.viewportWidth = 390
})

it('shows the three stored pick years and labels accessible pick rows', async () => {
    await act(async () => { screen = create(React.createElement(PicksBankList, { picks: [2028, 2029, 2030].map(year => ({ ...pick, id: String(year), seasonYear: storedDraftYear(year) })) })) })
    for (const year of [2028, 2029, 2030]) expect(text()).toContain(`${year} R1`)
    expect(text()).not.toContain('2031')
    expect(screen.root.findAll(node => typeof node.props?.accessibilityLabel === 'string' && node.props?.accessibilityLabel.startsWith('2028 Round 1, from A')).length).toBeGreaterThan(0)
})

it('uses the stored pick year in roster, trade, trade block and accessible selection labels', async () => {
    await act(async () => { screen = create(React.createElement(React.Fragment, null,
        React.createElement(RosterPickItem, { pick, myTeamName: 'A' }),
        React.createElement(AssetList, { items: [pick], label: 'You receive' }),
        React.createElement(TradeBlockPickRow, { item: { _type: 'blockPick', pick }, listed: false, busy: false, myTeamName: 'A', onList: vi.fn() }),
        React.createElement(TradeAssetColumn, { roster: [], picks: [pick], avgMap: new Map(), avgStatsMap: new Map(), selectedPlayerIds: new Set<string>(), selectedPickIds: new Set<string>(), onTogglePlayer: vi.fn(), onTogglePick: vi.fn(), emptyText: 'None' }),
    )) })
    expect(text().match(/2028 Round 1/g)).toHaveLength(4)
    expect(text()).not.toContain('2027')
    expect(screen.root.findAll(node => node.props?.accessibilityLabel === 'List 2028 Round 1 pick on trade block')).toHaveLength(1)
    expect(screen.root.findAll(node => /2028 Round 1 pick via A for trade/.test(node.props?.accessibilityLabel ?? ''))).toHaveLength(1)
})

it('shows every currently owned pick in Mine and excludes traded-away picks', async () => {
    const retained = { ...pick, id: 'retained' }
    const received = { ...pick, id: 'received', originalOwnerMemberId: 'b', originalTeamName: 'B' }
    const sent = { ...pick, id: 'sent', currentOwnerMemberId: 'b', currentTeamName: 'B' }
    await act(async () => { screen = create(React.createElement(PicksBankList, { picks: [retained, received, sent], myMemberId: 'a' })) })
    const rows = () => screen.root.findAll(node => node.props.role === 'listitem')
    expect(rows()).toHaveLength(2)
    expect(rows().map(row => row.props.accessibilityLabel)).toEqual([
        '2028 Round 1, from A, owner You, original pick',
        '2028 Round 1, from B, owner You, traded pick',
    ])
    const filters = screen.root.findByType('SegmentedControl' as React.ElementType)
    expect(filters.props.options.map((option: { badge: number }) => option.badge)).toEqual([2, 3, 2])
    await act(async () => filters.props.onChange('traded'))
    expect(rows()).toHaveLength(2)
    await act(async () => filters.props.onChange('all'))
    expect(rows()).toHaveLength(3)
})

it('keeps an honest Mine empty state when all original picks were traded away', async () => {
    await act(async () => { screen = create(React.createElement(PicksBankList, { picks: [{ ...pick, currentOwnerMemberId: 'b' }], myMemberId: 'a' })) })
    expect(screen.root.findAll(node => node.props.role === 'listitem')).toHaveLength(0)
    expect(screen.root.findByType('EmptyState' as React.ElementType).props.message).toBe('No picks assigned to you yet.')
})


it('shows five years of picks in the league tab at 390 pixels', async () => {
    const picks = [2028, 2029, 2030, 2031, 2032].flatMap(seasonYear => [1, 2, 3].map(round => ({
        ...pick, id: `${seasonYear}-${round}`, pickId: `${seasonYear}-${round}`, seasonYear: storedDraftYear(seasonYear), round,
    })))
    await act(async () => { screen = create(React.createElement(PicksBankList, { picks, myMemberId: 'a' })) })
    expect(screen.root.findAll(node => node.props.role === 'listitem')).toHaveLength(15)
    expect(text()).toContain('You own all your picks, 2028–2032')
    for (const year of [2028, 2029, 2030, 2031, 2032]) expect(text()).toContain(`${year} R3`)
})

it('lets the trade builder select fifth-year picks at 390 pixels', async () => {
    const onTogglePick = vi.fn()
    const picks = [2028, 2029, 2030, 2031, 2032].flatMap(seasonYear => [1, 2, 3].map(round => ({
        ...pick, id: `${seasonYear}-${round}`, pickId: `${seasonYear}-${round}`, seasonYear: storedDraftYear(seasonYear), round,
    })))
    await act(async () => { screen = create(React.createElement(TradeAssetColumn, {
        roster: [], picks,
        avgMap: new Map(), avgStatsMap: new Map(), selectedPlayerIds: new Set<string>(), selectedPickIds: new Set<string>(),
        onTogglePlayer: vi.fn(), onTogglePick, emptyText: 'None',
    })) })
    for (const year of [2028, 2029, 2030, 2031, 2032]) expect(text()).toContain(`${year} Round 3`)
    const fifthYear = screen.root.findAllByType('Pressable' as React.ElementType).find(node => /Select 2032 Round 3 pick/.test(node.props.accessibilityLabel ?? ''))
    expect(fifthYear).toBeDefined()
    await act(async () => fifthYear?.props.onPress())
    expect(onTogglePick).toHaveBeenCalledWith('2032-3')
})

// The ask: every pick shows, in parentheses right beside it, the slot it is projected to land in,
// and the real slot once the draft order is set.
describe('slot beside every pick', () => {
    const pickLock = { assetKind: 'pick' as const, assetId: 'pick', sourceKind: 'trade' as const, sourceId: 'trade', reason: 'Locked' }
    const everySurface = (slots: { projectedSlot: number; draftSlot?: number }) => {
        const slotted = { ...pick, ...slots }
        return React.createElement(React.Fragment, null,
            React.createElement(RosterPickItem, { pick: slotted, myTeamName: 'A' }),
            React.createElement(PicksBankList, { picks: [slotted], myMemberId: 'a', locks: [pickLock] }),
            React.createElement(AssetList, { items: [slotted], label: 'You receive' }),
            React.createElement(TradeBlockPickRow, { item: { _type: 'blockPick', pick: slotted }, listed: false, busy: false, myTeamName: 'A', onList: vi.fn() }),
            React.createElement(TradeBlockListingRow, { item: { _type: 'blockItem', item: { id: 'listing', memberId: 'b', teamName: 'B', asset: slotted, note: null, updatedAt: '2026-10-24T12:00:00Z' } }, myMemberId: 'a', blockBusyId: null, onRemove: vi.fn(), onSaveNote: vi.fn() }),
            React.createElement(TradeAssetColumn, { roster: [], picks: [slotted], avgMap: new Map(), avgStatsMap: new Map(), selectedPlayerIds: new Set<string>(), selectedPickIds: new Set<string>(), onTogglePlayer: vi.fn(), onTogglePick: vi.fn(), emptyText: 'None' }),
        )
    }
    const ownText = (node: ReactTestInstance) => React.Children.toArray(node.props.children).filter(child => typeof child === 'string').join('')
    const slotNodes = () => screen.root.findAll(node => node.type === ('Text' as React.ElementType) && /^\s*\((proj\.\u00a0)?\d+\.\d{2}\)$/.test(ownText(node)))
    const spokenLabels = () => screen.root.findAll(node => typeof node.props?.accessibilityLabel === 'string').map(node => String(node.props.accessibilityLabel))
    const shownText = (node: ReactTestInstance): string => node.children.map(child => typeof child === 'string' ? child : shownText(child)).join('')

    it('shows the projected slot muted inside the pick label on roster, league picks, trade and trade block screens', async () => {
        await act(async () => { screen = create(everySurface({ projectedSlot: 4 })) })
        const slots = slotNodes()
        expect(slots.map(node => ownText(node).trim())).toEqual(Array(6).fill('(proj.\u00a01.04)'))
        for (const node of slots) {
            expect(node.parent?.type).toBe('Text')
            expect(node.props.style).toEqual({ color: colors.textMuted, fontWeight: fontWeight.regular })
        }
        expect(spokenLabels()).toEqual(expect.arrayContaining([
            '2028 Round 1 (projected pick 4 of round 1)',
            '2028 Round 1 (projected pick 4 of round 1), from A, owner You, original pick',
            '2028 Round 1 (projected pick 4 of round 1) (orig. A)',
            'List 2028 Round 1 (projected pick 4 of round 1) pick on trade block',
            'Offer for 2028 Round 1 pick (projected pick 4 of round 1)',
            'Select 2028 Round 1 (projected pick 4 of round 1) pick via A for trade',
        ]))
    })

    // On a phone a pick label shares its row with badges, locks and buttons, so it must be free to wrap or its slot is cut off.
    it('lets a narrow pick label wrap so its slot is never cut off', async () => {
        const slotted = { ...pick, projectedSlot: 4 }
        const stamped = { seasonYear: slotted.seasonYear, round: 1, originalTeamName: 'A', projectedSlot: 4 }
        await act(async () => { screen = create(React.createElement(React.Fragment, null, everySurface({ projectedSlot: 4 }),
            React.createElement(TradePickLabel, { pick: slotted }),
            React.createElement(ParticipantTradePanel, { participant: { memberId: 'a', destinationIds: ['b'], defaultDestinationId: 'b', roster: [], picks: [slotted],
                selectedPlayerIds: new Set<string>(), selectedPickIds: new Set(['pick']), playerDestinationIds: {}, pickDestinationIds: {}, faabInputs: {} },
                myMemberId: 'a', faabEnabled: false, avgMap: new Map(), avgStatsMap: new Map(), participantName: () => 'B',
                onTogglePlayer: vi.fn(), onTogglePick: vi.fn(), blockedPlayerIds: new Set<string>(), blockedPickIds: new Set<string>(),
                onPlayerDestinationChange: vi.fn(), onPickDestinationChange: vi.fn(), onFaabChange: vi.fn() }),
            React.createElement(TradeAnalysisSummary, { participantName: String, analysis: { strategy: 'overall', teams: [], sources: [], confidence: 0.7, missingInputs: [], assumptions: [],
                assets: [{ kind: 'pick', assetId: 'pick', label: tradeAnalysisPickLabel(slotted), ...stamped, values: { overall: 619, contend: 619, rebuild: 619 }, ranges: {},
                    components: { production: 0, projection: 0, market: 705, age: 0, healthMultiplier: 1, movementMultiplier: 1, replacement: 0, rosterSlot: 0, package: 0, shortTermPoints: 0, longTermValue: 705 }, sources: [], confidence: 0.7, missingInputs: [], assumptions: [] }] } }),
        )) })
        const slots = slotNodes()
        expect(slots).toHaveLength(9)
        for (const node of slots) {
            const label = node.parent!
            const ownLine = React.Children.toArray(label.props.children).length === 1
            expect(ownLine || label.props.numberOfLines === undefined || label.props.numberOfLines >= 2).toBe(true)
        }
        const analysed = slots.filter(node => node.parent!.props.accessibilityLabel === '2028 Round 1 (projected pick 4 of round 1) · A')
        expect(analysed.map(node => node.parent!.props.numberOfLines)).toEqual([2])
        const [lock] = screen.root.findAllByType(LockedAssetNotice).filter(node => node.props.locks.length)
        expect(lock.parent!.findAll(node => slots.includes(node))).toHaveLength(0)
    })

    // The ask puts the slot beside every pick. Trading a pick stays locked once its draft starts, and an offer that
    // selected it before then still names it with the real slot the draft gave it.
    it('keeps the real slot on a selected pick its team can no longer trade', async () => {
        const started = { ...pick, projectedSlot: 2, draftSlot: 3 }
        await act(async () => { screen = create(React.createElement(ParticipantTradePanel, { participant: { memberId: 'a', destinationIds: ['b'], defaultDestinationId: 'b', roster: [], picks: [],
            unavailablePicks: [started], selectedPlayerIds: new Set<string>(), selectedPickIds: new Set(['pick']), playerDestinationIds: {}, pickDestinationIds: {}, faabInputs: {} },
            myMemberId: 'a', faabEnabled: false, avgMap: new Map(), avgStatsMap: new Map(), participantName: () => 'B',
            onTogglePlayer: vi.fn(), onTogglePick: vi.fn(), blockedPlayerIds: new Set<string>(), blockedPickIds: new Set<string>(),
            onPlayerDestinationChange: vi.fn(), onPickDestinationChange: vi.fn(), onFaabChange: vi.fn() })) })
        const slots = slotNodes()
        expect(slots.map(node => shownText(node.parent!))).toEqual(['2028 Round 1 (1.03)'])
        expect(slots[0].parent!.props.accessibilityLabel).toBe('2028 Round 1 (pick 3 of round 1)')
        expect(text()).toContain('Unavailable from this team')
    })

    // The ask covers every pick: past 440 pixels the league picks table puts the slot beside the round, not on a line of its own.
    it('shows the projected slot beside the round in the wide league picks table', async () => {
        viewport.viewportWidth = 1024
        await act(async () => { screen = create(React.createElement(PicksBankList, { picks: [{ ...pick, projectedSlot: 4 }], myMemberId: 'a' })) })
        const slots = slotNodes()
        expect(slots.map(node => ownText(node).trim())).toEqual(['(proj.\u00a01.04)'])
        expect(ownText(slots[0].parent!)).toBe('R1')
    })

    it('shows the draft order slot without proj. once the order is set', async () => {
        await act(async () => { screen = create(everySurface({ projectedSlot: 4, draftSlot: 7 })) })
        expect(slotNodes().map(node => ownText(node).trim())).toEqual(Array(6).fill('(1.07)'))
        expect(spokenLabels()).toContain('2028 Round 1 (pick 7 of round 1)')
        expect(spokenLabels().join('\n')).not.toContain('projected')
    })

    // The ask covers every pick, completed trades in League > History included; a screen reader hears each slot in words.
    it('shows each pick slot in completed trade history', async () => {
        const asset = (round: number, slots: { projectedSlot?: number; draftSlot?: number }) => ({ kind: 'pick' as const,
            label: `2028 Round ${round} (orig. B)`, seasonYear: 2028, round, originalTeamName: 'B', ...slots })
        await act(async () => { screen = create(React.createElement(LeagueTradeHistory, {
            trades: [{ id: 'trade', seasonId: 'season', completedAt: '2027-10-24T12:00:00Z', participants: [
                { memberId: 'a', teamName: 'A', received: [asset(1, { projectedSlot: 4 }), asset(2, { projectedSlot: 4, draftSlot: 7 }), { kind: 'faab', label: '$5 FAAB' }] },
                { memberId: 'b', teamName: 'B', received: [{ kind: 'pick', label: '2029 Round 1 (orig. A)' }] },
            ] }],
            tradeCounts: [], tradeSeasons: [{ id: 'season', year: 2028, isCurrent: true, count: 1, withoutManagers: 0 }],
        })) })
        const slots = slotNodes()
        expect(slots.map(node => ownText(node).trim())).toEqual(['(proj.\u00a01.04)', '(2.07)'])
        for (const node of slots) expect(node.props.style).toEqual({ color: colors.textMuted, fontWeight: fontWeight.regular })
        const line = slots[0].parent!
        expect(slots[1].parent).toBe(line)
        expect(shownText(line)).toBe('Received 2028 Round 1 (proj.\u00a01.04) (orig. B) · 2028 Round 2 (2.07) (orig. B) · $5 FAAB')
        expect(line.props.accessibilityLabel).toBe('Received 2028 Round 1 (projected pick 4 of round 1) (orig. B) · 2028 Round 2 (pick 7 of round 2) (orig. B) · $5 FAAB')
        expect(spokenLabels()).toContain('Received 2029 Round 1 (orig. A)')
    })

    // The ask covers every pick, the trade analysis included; a screen reader hears the slot in words, not "proj. 1.04".
    it('shows each analysed pick slot muted and speaks it in full, and keeps an older saved analysis label as it was', async () => {
        const valued = (assetId: string, fields: { label: string } & Record<string, unknown>) => ({ kind: 'pick' as const, assetId, values: { overall: 619, contend: 619, rebuild: 619 }, ranges: {},
            components: { production: 0, projection: 0, market: 705, age: 0, healthMultiplier: 1, movementMultiplier: 1, replacement: 0, rosterSlot: 0, package: 0, shortTermPoints: 0, longTermValue: 705 }, sources: [], confidence: 0.7, missingInputs: [], assumptions: [], ...fields })
        const held = (round: number, slots: { projectedSlot: number; draftSlot?: number }) => ({ seasonYear: storedDraftYear(2028), round, originalTeamName: 'A', ...slots })
        await act(async () => { screen = create(React.createElement(TradeAnalysisSummary, { participantName: String, analysis: { strategy: 'overall', teams: [], sources: [], confidence: 0.7, missingInputs: [], assumptions: [], assets: [
            valued('projected', { label: tradeAnalysisPickLabel(held(1, { projectedSlot: 4 })), ...held(1, { projectedSlot: 4 }) }),
            valued('ordered', { label: tradeAnalysisPickLabel(held(2, { projectedSlot: 4, draftSlot: 7 })), ...held(2, { projectedSlot: 4, draftSlot: 7 }) }),
            valued('saved', { label: '2029 Round 1 · B', seasonYear: 2029, round: 1 }),
        ] } })) })
        const slots = slotNodes()
        expect(slots.map(node => ownText(node).trim())).toEqual(['(proj.\u00a01.04)', '(2.07)'])
        for (const node of slots) expect(node.props.style).toEqual({ color: colors.textMuted, fontWeight: fontWeight.regular })
        expect(slots.map(node => shownText(node.parent!))).toEqual(['2028 Round 1 (proj.\u00a01.04) · A', '2028 Round 2 (2.07) · A'])
        expect(slots.map(node => node.parent!.props.accessibilityLabel)).toEqual(['2028 Round 1 (projected pick 4 of round 1) · A', '2028 Round 2 (pick 7 of round 2) · A'])
        expect(text()).toContain('2029 Round 1 · B')
    })
})
