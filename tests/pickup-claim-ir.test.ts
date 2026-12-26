// @vitest-environment happy-dom
import React from 'react'
import { act, render, fireEvent, type RenderResult } from '@testing-library/react'
import { findAllByLabel, findAllByTestId, findByLabel, findByTestId, labelOf, press, pressables } from '@/tests/helpers/dom-tree'
import { findAllMocks } from '@/tests/helpers/mock-host'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import ClaimPlayerScreen from '@/components/screens/modals/claim-player'
import { rosterPlayer } from './helpers/fixtures'

vi.mock('@/lib/cache/screen-cache', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ cachedScreenView: () => undefined, subscribeScreenView: () => () => {},
    readScreenView: async () => ({ context: { seasonId: 'season' }, player: { id: 'target', display_name: mockHost('IR target'), injury_status: mocks.injury },
        roster: await mocks.read(), priority: 1, clearsAt: null, transactionState: null, members: [{ id: 'member', user_id: 'user' }], claims: [], taxiExitIds: [] }),
}) })
vi.mock('@/lib/shared/season', () => ({ getCurrentSeasonId: async () => 'season' }))

const mocks = vi.hoisted(() => ({ claim: vi.fn(), read: vi.fn(), injury: 'Out' as string | null, epoch: 0, alert: vi.fn() }))
vi.mock('@/lib/window-dimensions', () => ({ useWindowDimensions: () => ({ width: 402, height: 874 }) }))
vi.mock('@/components/ui/MaterialIcons', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ default: mockHost('Icon') }) })
vi.mock('@/lib/navigation', () => ({ Stack: { Screen: () => null }, useLocalSearchParams: () => ({ playerId: 'target' }), useRouter: () => ({ replace: vi.fn() }) }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'user' } }) }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({ current: { id: 'member' }, currentLeague: { id: 'league', roster_size: 1, ir_slots: 1, taxi_slots: 0, status: 'active' } }) }))
vi.mock('@/hooks/use-online-status', () => ({ useOnlineStatus: () => true }))
vi.mock('@/components/ui/useGoBack', () => ({ useGoBack: () => vi.fn() }))
vi.mock('@/components/ui', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ LoadingState: mockHost('LoadingState'), usePageMetrics: () => ({ padX: 16, usableWidth: 370 }), PageHeader: ({ actions }: { actions: React.ReactNode }) => React.createElement('Header', null, actions) }) })
vi.mock('@/components/ui/ScreenFrame', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ ScreenFrame: mockHost('ScreenFrame') }) })
vi.mock('@/components/Avatar', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Avatar: mockHost('Avatar') }) })
vi.mock('@/components/EmptyState', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ EmptyState: mockHost('EmptyState'), StatusEmptyState: mockHost('StatusEmptyState') }) })
vi.mock('@/lib/league', () => ({ getLeagueMembers: async () => [{ id: 'member', user_id: 'user' }] }))
vi.mock('@/lib/roster', () => ({ getRoster: mocks.read }))
vi.mock('@/lib/players', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ getPlayer: async () => ({ id: 'target', display_name: mockHost('IR target'), injury_status: mocks.injury }) }) })
vi.mock('@/lib/waivers', () => ({ claimProcessDateLabel: () => 'Tomorrow', claimProcessTimeLabel: () => 'tomorrow', getMyWaiverPriority: async () => 1, scheduledClaimLabel: () => 'Tomorrow', getWaiverClearsAt: async () => null, submitWaiverClaim: mocks.claim }))
vi.mock('@/lib/roster-add-flow', () => ({ loadAddLimitState: async () => null }))
vi.mock('@/lib/format', () => ({ isIneligibleIR: () => false, playerHeadshotUrl: () => null }))
vi.mock('@/lib/alert', () => ({ showAlert: mocks.alert, showSuccess: vi.fn(), confirmAction: vi.fn() }))
vi.mock('@/lib/persistent-cache', () => ({ readPersistentCache: () => null, writePersistentCache: vi.fn() }))
vi.mock('@/components/league/draft-room/useDraftActivity', () => { const gate = { canRead: () => true, canAct: () => true, capture: () => 0, isCurrent: () => true, markReady: vi.fn(), blockActions: vi.fn() }; return { useDraftActivity: () => ({ ...gate, epoch: mocks.epoch }) } })
vi.mock('@/components/IRResolutionModal', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ IRResolutionModal: mockHost('IRResolutionModal') }) })
let screen: RenderResult
const type = (value: string) => value as React.ElementType
const toggle = () => {
    const row = screen.baseElement.find(node => node.tagName === 'BUTTON' && node.getAttribute('role') === 'switch')
    const value = row.getAttribute('aria-checked') as boolean
    return { props: { value, onValueChange: (next: boolean) => { if (next !== value) fireEvent.click(row) } } }
}
const submit = () => pressables(screen.baseElement).find(node => node.getAttribute('aria-label') === 'Submit waiver claim')!
beforeEach(async () => {
    vi.clearAllMocks(); mocks.injury = 'Out'; mocks.epoch = 0
    mocks.read.mockResolvedValue([rosterPlayer()])
    await act(async () => { screen = render(React.createElement(ClaimPlayerScreen)) })
})
afterEach(async () => { await act(async () => screen.unmount()) })
it('defaults eligible claims to IR with no drop despite a full active roster', async () => {
    expect((toggle() as HTMLInputElement).value).toBe(true)
    await act(async () => press(submit()))
    expect(mocks.claim).toHaveBeenCalledWith('member', 'league', 'target', undefined, { bidAmount: 0, toIr: true })
})
// Requested: a claim to a full active roster needs no drop up front. The nightly waiver run
// moves Out players to IR before claims, and the claim fails then if there is still no room.
it('claims to a full active roster without a drop when the owner turns off IR, and keeps that choice on refresh', async () => {
    await act(async () => toggle().props.onValueChange(false))
    mocks.epoch += 1
    await act(async () => screen.rerender(React.createElement(ClaimPlayerScreen)))
    expect((toggle() as HTMLInputElement).value).toBe(false)
    expect([...screen.baseElement.querySelectorAll<HTMLElement>('span')].flatMap(node => node.textContent)).toContain('DROP A PLAYER (optional)')
    expect(findByTestId(screen.baseElement, 'claim-full-roster-note').textContent)
        .toBe('Your active roster is full. Without a drop, this claim goes through only if a spot opens before it processes.')
    expect((submit() as HTMLButtonElement).disabled).toBe(false)
    await act(async () => press(submit()))
    expect(mocks.alert).not.toHaveBeenCalled()
    expect(mocks.claim).toHaveBeenCalledExactlyOnceWith('member', 'league', 'target', undefined, { bidAmount: 0, toIr: false })
})
it('sends the chosen drop with an active claim', async () => {
    await act(async () => toggle().props.onValueChange(false))
    const drop = findByLabel(screen.baseElement, 'Select Player A to drop')
    await act(async () => press(drop))
    expect(findAllByTestId(screen.baseElement, 'claim-full-roster-note')).toHaveLength(0)
    await act(async () => press(submit()))
    expect(mocks.claim).toHaveBeenCalledWith('member', 'league', 'target', 'player-a', { bidAmount: 0, toIr: false })
})
it.each(['healthy', 'full IR'])('omits IR placement for %s', async reason => {
    if (reason === 'healthy') mocks.injury = null
    else mocks.read.mockResolvedValue([rosterPlayer({ is_on_ir: true }), rosterPlayer()])
    mocks.epoch += 1
    await act(async () => screen.rerender(React.createElement(ClaimPlayerScreen)))
    expect(findAllMocks(screen.baseElement, 'Switch')).toHaveLength(0)
})

it.each(['trade', 'claim'] as const)('shows one %s lock icon in the claim drop picker and keeps selection disabled', async sourceKind => {
    const locked = rosterPlayer({ assetLocks: [{ assetKind: 'player', assetId: 'player-a', sourceKind, sourceId: 'reservation-id', reason: 'Old reservation sentence with reservation-id.' }] })
    mocks.read.mockResolvedValue([locked])
    mocks.injury = null
    mocks.epoch += 1
    await act(async () => screen.rerender(React.createElement(ClaimPlayerScreen)))
    const drop = findByLabel(screen.baseElement, 'Select Player A to drop')
    expect((drop as HTMLButtonElement).disabled).toBe(true)
    expect(findAllByLabel(screen.baseElement, `Locked by a pending ${sourceKind === 'trade' ? 'trade' : 'waiver claim'}`)).toHaveLength(1)
    expect(screen.baseElement.textContent).not.toContain('reservation-id')
})

it('offers full IR after selecting its own IR drop and keeps the selection visible', async () => {
    const injured = rosterPlayer({ id: 'ir-row', is_on_ir: true })
    injured.players = { ...injured.players, id: 'ir-player', display_name: 'IR Drop', injury_status: 'Out' }
    mocks.read.mockResolvedValue([rosterPlayer(), injured]); mocks.epoch += 1
    await act(async () => screen.rerender(React.createElement(ClaimPlayerScreen)))
    expect(findAllByLabel(screen.baseElement, 'Place on IR')).toHaveLength(0)
    const drop = findByLabel(screen.baseElement, 'Select IR Drop to drop')
    expect(drop).toBeDefined()
    await act(async () => press(drop))
    expect((toggle() as HTMLInputElement).value).toBe(true)
    expect(screen.baseElement.textContent).toContain('IR')
    await act(async () => press(submit()))
    expect(mocks.claim).toHaveBeenCalledWith('member', 'league', 'target', 'ir-player', { bidAmount: 0, toIr: true })
})
it('allows a claim whose chosen drop is the healthy IR player', async () => {
    const healed = rosterPlayer({ id: 'ir-row', is_on_ir: true })
    healed.players = { ...healed.players, id: 'ir-player', display_name: 'Healthy IR', injury_status: null }
    mocks.read.mockResolvedValue([healed]); mocks.epoch += 1
    await act(async () => screen.rerender(React.createElement(ClaimPlayerScreen)))
    await act(async () => press(pressables(screen.baseElement).find(node => labelOf(node) === 'Select Healthy IR to drop')!))
    await act(async () => press(submit()))
    expect(mocks.claim).toHaveBeenCalledExactlyOnceWith('member', 'league', 'target', 'ir-player', expect.any(Object))
})
