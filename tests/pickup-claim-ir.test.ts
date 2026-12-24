import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import ClaimPlayerScreen from '@/components/screens/modals/claim-player'
import { rosterPlayer } from './helpers/fixtures'

vi.mock('@/lib/cache/screen-cache', () => ({ cachedScreenView: () => undefined, subscribeScreenView: () => () => {},
    readScreenView: async () => ({ context: { seasonId: 'season' }, player: { id: 'target', display_name: 'IR target', injury_status: mocks.injury },
        roster: await mocks.read(), priority: 1, clearsAt: null, transactionState: null, members: [{ id: 'member', user_id: 'user' }], claims: [], taxiExitIds: [] }),
}))
vi.mock('@/lib/shared/season', () => ({ getCurrentSeasonId: async () => 'season' }))

const mocks = vi.hoisted(() => ({ claim: vi.fn(), read: vi.fn(), injury: 'Out' as string | null, epoch: 0, alert: vi.fn() }))
vi.mock('react-native', () => ({ Image: 'Image', View: 'View', Text: 'Text', Pressable: 'Pressable', TextInput: 'TextInput', Switch: 'Switch', ScrollView: 'ScrollView', Platform: { OS: 'web' }, StyleSheet: { create: (styles: unknown) => styles }, useWindowDimensions: () => ({ width: 402, height: 874 }) }))
vi.mock('@/components/ui/MaterialIcons', () => ({ default: 'Icon' }))
vi.mock('@/lib/navigation', () => ({ Stack: { Screen: () => null }, useLocalSearchParams: () => ({ playerId: 'target' }), useRouter: () => ({ replace: vi.fn() }) }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'user' } }) }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({ current: { id: 'member' }, currentLeague: { id: 'league', roster_size: 1, ir_slots: 1, taxi_slots: 0, status: 'active' } }) }))
vi.mock('@/hooks/use-online-status', () => ({ useOnlineStatus: () => true }))
vi.mock('@/components/ui/useGoBack', () => ({ useGoBack: () => vi.fn() }))
vi.mock('@/components/ui', () => ({ LoadingState: 'LoadingState', usePageMetrics: () => ({ padX: 16, usableWidth: 370 }), PageHeader: ({ actions }: { actions: React.ReactNode }) => React.createElement('Header', null, actions) }))
vi.mock('@/components/ui/ScreenFrame', () => ({ ScreenFrame: 'ScreenFrame' }))
vi.mock('@/components/Avatar', () => ({ Avatar: 'Avatar' }))
vi.mock('@/components/EmptyState', () => ({ EmptyState: 'EmptyState', StatusEmptyState: 'StatusEmptyState' }))
vi.mock('@/lib/league', () => ({ getLeagueMembers: async () => [{ id: 'member', user_id: 'user' }] }))
vi.mock('@/lib/roster', () => ({ getRoster: mocks.read }))
vi.mock('@/lib/players', () => ({ getPlayer: async () => ({ id: 'target', display_name: 'IR target', injury_status: mocks.injury }) }))
vi.mock('@/lib/waivers', () => ({ claimProcessDateLabel: () => 'Tomorrow', claimProcessTimeLabel: () => 'tomorrow', getMyWaiverPriority: async () => 1, scheduledClaimLabel: () => 'Tomorrow', getWaiverClearsAt: async () => null, submitWaiverClaim: mocks.claim }))
vi.mock('@/lib/roster-add-flow', () => ({ loadAddLimitState: async () => null }))
vi.mock('@/lib/format', () => ({ isIneligibleIR: () => false, playerHeadshotUrl: () => null }))
vi.mock('@/lib/alert', () => ({ showAlert: mocks.alert, showSuccess: vi.fn(), confirmAction: vi.fn() }))
vi.mock('@/lib/persistent-cache', () => ({ readPersistentCache: () => null, writePersistentCache: vi.fn() }))
vi.mock('@/components/league/draft-room/useDraftActivity', () => { const gate = { canRead: () => true, canAct: () => true, capture: () => 0, isCurrent: () => true, markReady: vi.fn(), blockActions: vi.fn() }; return { useDraftActivity: () => ({ ...gate, epoch: mocks.epoch }) } })
vi.mock('@/components/IRResolutionModal', () => ({ IRResolutionModal: 'IRResolutionModal' }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let screen: ReactTestRenderer
const type = (value: string) => value as React.ElementType
const toggle = () => {
    const row = screen.root.find(node => node.type === 'button' && node.props.role === 'switch')
    const value = row.props['aria-checked'] as boolean
    return { props: { value, onValueChange: (next: boolean) => { if (next !== value) row.props.onClick() } } }
}
const submit = () => screen.root.findAllByType(type('Pressable')).find(node => node.props.accessibilityLabel === 'Submit waiver claim')!
beforeEach(async () => {
    vi.clearAllMocks(); mocks.injury = 'Out'; mocks.epoch = 0
    mocks.read.mockResolvedValue([rosterPlayer()])
    await act(async () => { screen = create(React.createElement(ClaimPlayerScreen)) })
})
afterEach(async () => { await act(async () => screen.unmount()) })
it('defaults eligible claims to IR with no drop despite a full active roster', async () => {
    expect(toggle().props.value).toBe(true)
    await act(async () => submit().props.onPress())
    expect(mocks.claim).toHaveBeenCalledWith('member', 'league', 'target', undefined, { bidAmount: 0, toIr: true })
})
// Requested: a claim to a full active roster needs no drop up front. The nightly waiver run
// moves Out players to IR before claims, and the claim fails then if there is still no room.
it('claims to a full active roster without a drop when the owner turns off IR, and keeps that choice on refresh', async () => {
    await act(async () => toggle().props.onValueChange(false))
    mocks.epoch += 1
    await act(async () => screen.update(React.createElement(ClaimPlayerScreen)))
    expect(toggle().props.value).toBe(false)
    expect(screen.root.findAllByType(type('Text')).flatMap(node => node.props.children)).toContain('DROP A PLAYER (optional)')
    expect(screen.root.findByProps({ testID: 'claim-full-roster-note' }).props.children)
        .toBe('Your active roster is full. Without a drop, this claim goes through only if a spot opens before it processes.')
    expect(submit().props.disabled).toBe(false)
    await act(async () => submit().props.onPress())
    expect(mocks.alert).not.toHaveBeenCalled()
    expect(mocks.claim).toHaveBeenCalledExactlyOnceWith('member', 'league', 'target', undefined, { bidAmount: 0, toIr: false })
})
it('sends the chosen drop with an active claim', async () => {
    await act(async () => toggle().props.onValueChange(false))
    const drop = screen.root.findAllByType(type('Pressable')).find(node => node.props.accessibilityLabel === 'Select Player A to drop')!
    await act(async () => drop.props.onPress())
    expect(screen.root.findAllByProps({ testID: 'claim-full-roster-note' })).toHaveLength(0)
    await act(async () => submit().props.onPress())
    expect(mocks.claim).toHaveBeenCalledWith('member', 'league', 'target', 'player-a', { bidAmount: 0, toIr: false })
})
it.each(['healthy', 'full IR'])('omits IR placement for %s', async reason => {
    if (reason === 'healthy') mocks.injury = null
    else mocks.read.mockResolvedValue([rosterPlayer({ is_on_ir: true }), rosterPlayer()])
    mocks.epoch += 1
    await act(async () => screen.update(React.createElement(ClaimPlayerScreen)))
    expect(screen.root.findAllByType(type('Switch'))).toHaveLength(0)
})

it.each(['trade', 'claim'] as const)('shows one %s lock icon in the claim drop picker and keeps selection disabled', async sourceKind => {
    const locked = rosterPlayer({ assetLocks: [{ assetKind: 'player', assetId: 'player-a', sourceKind, sourceId: 'reservation-id', reason: 'Old reservation sentence with reservation-id.' }] })
    mocks.read.mockResolvedValue([locked])
    mocks.injury = null
    mocks.epoch += 1
    await act(async () => screen.update(React.createElement(ClaimPlayerScreen)))
    const drop = screen.root.findByProps({ accessibilityLabel: 'Select Player A to drop' })
    expect(drop.props.disabled).toBe(true)
    expect(screen.root.findAllByProps({ accessibilityLabel: `Locked by a pending ${sourceKind === 'trade' ? 'trade' : 'waiver claim'}` })).toHaveLength(1)
    expect(JSON.stringify(screen.toJSON())).not.toContain('reservation-id')
})

it('offers full IR after selecting its own IR drop and keeps the selection visible', async () => {
    const injured = rosterPlayer({ id: 'ir-row', is_on_ir: true })
    injured.players = { ...injured.players, id: 'ir-player', display_name: 'IR Drop', injury_status: 'Out' }
    mocks.read.mockResolvedValue([rosterPlayer(), injured]); mocks.epoch += 1
    await act(async () => screen.update(React.createElement(ClaimPlayerScreen)))
    expect(screen.root.findAllByProps({ accessibilityLabel: 'Place on IR' })).toHaveLength(0)
    const drop = screen.root.findAllByType(type('Pressable')).find(node => node.props.accessibilityLabel === 'Select IR Drop to drop')!
    expect(drop).toBeDefined()
    await act(async () => drop.props.onPress())
    expect(toggle().props.value).toBe(true)
    expect(JSON.stringify(screen.toJSON())).toContain('IR')
    await act(async () => submit().props.onPress())
    expect(mocks.claim).toHaveBeenCalledWith('member', 'league', 'target', 'ir-player', { bidAmount: 0, toIr: true })
})
it('allows a claim whose chosen drop is the healthy IR player', async () => {
    const healed = rosterPlayer({ id: 'ir-row', is_on_ir: true })
    healed.players = { ...healed.players, id: 'ir-player', display_name: 'Healthy IR', injury_status: null }
    mocks.read.mockResolvedValue([healed]); mocks.epoch += 1
    await act(async () => screen.update(React.createElement(ClaimPlayerScreen)))
    await act(async () => screen.root.findAllByType(type('Pressable')).find(node => node.props.accessibilityLabel === 'Select Healthy IR to drop')!.props.onPress())
    await act(async () => submit().props.onPress())
    expect(mocks.claim).toHaveBeenCalledExactlyOnceWith('member', 'league', 'target', 'ir-player', expect.any(Object))
})
