// @vitest-environment happy-dom
import React from 'react'
import { act, render, fireEvent, type RenderResult } from '@testing-library/react'
import { elements } from '@/tests/helpers/dom-tree'
import { findAllMocks } from '@/tests/helpers/mock-host'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import ClaimPlayerScreen from '@/components/screens/modals/claim-player'
import { rosterPlayer } from '@/tests/helpers/fixtures'

vi.mock('@/lib/cache/screen-cache', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ cachedScreenView: () => undefined, subscribeScreenView: () => () => {},
    readScreenView: async () => ({ context: { seasonId: 'season' }, player: { id: 'target', display_name: mockHost('IR target'), injury_status: mocks.injury },
        roster: await mocks.read(), priority: 1, clearsAt: null, transactionState: null, members: [{ id: 'member', user_id: 'user' }], claims: [], taxiExitIds: [] }),
}) })
vi.mock('@/lib/shared/season', () => ({ getCurrentSeasonId: async () => 'season' }))

const mocks = vi.hoisted(() => ({ claim: vi.fn(), read: vi.fn(), members: vi.fn(), injury: 'Out' as string | null, epoch: 0, alert: vi.fn(), league: {} as Record<string, unknown> }))
vi.mock('@/lib/window-dimensions', () => ({ useWindowDimensions: () => ({ width: 402, height: 874 }) }))
vi.mock('@/components/ui/MaterialIcons', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ default: mockHost('Icon') }) })
vi.mock('@/lib/navigation', () => ({ Stack: { Screen: () => null }, useLocalSearchParams: () => ({ playerId: 'target' }), useRouter: () => ({ replace: vi.fn() }) }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'user' } }) }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({ current: { id: 'member' }, currentLeague: mocks.league }) }))
vi.mock('@/hooks/use-online-status', () => ({ useOnlineStatus: () => true }))
vi.mock('@/components/ui/useGoBack', () => ({ useGoBack: () => vi.fn() }))
vi.mock('@/components/ui', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ LoadingState: mockHost('LoadingState'), usePageMetrics: () => ({ padX: 16, usableWidth: 370 }), PageHeader: ({ actions }: { actions: React.ReactNode }) => React.createElement('Header', null, actions) }) })
vi.mock('@/components/ui/ScreenFrame', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ ScreenFrame: mockHost('ScreenFrame') }) })
vi.mock('@/components/Avatar', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Avatar: mockHost('Avatar') }) })
vi.mock('@/components/EmptyState', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ EmptyState: mockHost('EmptyState'), StatusEmptyState: mockHost('StatusEmptyState') }) })
vi.mock('@/lib/league', () => ({ getLeagueMembers: mocks.members }))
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
const submit = () => elements(screen.baseElement).filter(node => node.tagName === 'BUTTON' && node.getAttribute('aria-label') === 'Submit waiver claim')[0]
const fullLimits = { id: 'league', roster_size: 1, ir_slots: 1, taxi_slots: 0, status: 'active' }
const setLeague = (league: Record<string, unknown>) => { mocks.league = league }
const rerender = () => act(async () => screen.rerender(React.createElement(ClaimPlayerScreen)))
const texts = () => [...screen.baseElement.querySelectorAll<HTMLElement>('span')].flatMap(node => node.textContent).join(' ')
const member = [{ id: 'member', user_id: 'user' }]
beforeEach(async () => {
    vi.clearAllMocks(); mocks.injury = 'Out'; mocks.epoch = 0
    setLeague(fullLimits)
    mocks.read.mockResolvedValue([rosterPlayer({ id: 'synthetic-active' })])
    mocks.members.mockResolvedValue(member)
})
afterEach(async () => { await act(async () => screen.unmount()) })
const mount = () => act(async () => { screen = render(React.createElement(ClaimPlayerScreen)) })

it('synthetic league: explains and disables Submit while roster limits are missing, then submits once they load', async () => {
    setLeague({ id: 'league', roster_size: 1, taxi_slots: 0, status: 'active' })
    await mount()
    expect((submit() as HTMLButtonElement).disabled).toBe(true)
    expect(submit().getAttribute('aria-description')).toBe('League roster settings are still loading. Try again in a moment.')
    expect(screen.baseElement.querySelector<HTMLElement>('[data-testid="claim-limits-loading"]')!.getAttribute('role')).toBe('status')
    await act(async () => fireEvent.click(submit()))
    expect(mocks.claim).not.toHaveBeenCalled()
    setLeague(fullLimits)
    await rerender()
    expect((submit() as HTMLButtonElement).disabled).toBe(false)
    expect([...screen.baseElement.querySelectorAll<HTMLElement>('[data-testid="claim-limits-loading"]')]).toHaveLength(0)
    await act(async () => fireEvent.click(submit()))
    expect(mocks.claim).toHaveBeenCalledExactlyOnceWith('member', 'league', 'target', undefined, { bidAmount: 0, toIr: true })
})

it.each([
    ['IR slots drop to zero', { ...fullLimits, ir_slots: 0 }, 'Roster settings changed'],
    ['limits go missing', { id: 'league', roster_size: 1, taxi_slots: 0, status: 'active' }, 'Roster settings loading'],
] as const)('synthetic league: no IR claim is written when %s during the membership read', async (_label, changed, title) => {
    await mount()
    expect((toggle() as HTMLInputElement).value).toBe(true)
    let release!: (value: typeof member) => void
    mocks.members.mockReturnValueOnce(new Promise(resolve => { release = resolve }))
    let pending!: Promise<void>
    await act(async () => { pending = fireEvent.click(submit()) })
    setLeague(changed)
    await rerender()
    expect(findAllMocks(screen.baseElement, 'Switch')).toHaveLength(0)
    await act(async () => { release(member); await pending })
    expect(mocks.claim).not.toHaveBeenCalled()
    expect(mocks.alert).toHaveBeenCalledWith(title, expect.any(String))
})

it('synthetic league: unchanged limits during the membership read still submit the IR claim', async () => {
    await mount()
    let release!: (value: typeof member) => void
    mocks.members.mockReturnValueOnce(new Promise(resolve => { release = resolve }))
    let pending!: Promise<void>
    await act(async () => { pending = fireEvent.click(submit()) })
    setLeague({ ...fullLimits })
    await rerender()
    await act(async () => { release(member); await pending })
    expect(mocks.claim).toHaveBeenCalledExactlyOnceWith('member', 'league', 'target', undefined, { bidAmount: 0, toIr: true })
    expect(mocks.alert).not.toHaveBeenCalled()
    expect(texts()).not.toContain('still loading')
})
