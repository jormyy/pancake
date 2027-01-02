// @vitest-environment happy-dom
import React from 'react'
import { act, render, fireEvent, type RenderResult } from '@testing-library/react'
import { elements, a11yState, findAllByLabel, findByLabel, hintOf, press, isSwitchOn, setSwitch } from '@/tests/helpers/dom-tree'
import { findAllMocks, findMock } from '@/tests/helpers/mock-host'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import ClaimPlayerScreen from '@/components/screens/modals/claim-player'
import { rosterPlayer } from './helpers/fixtures'

vi.mock('@/lib/cache/screen-cache', async () => { return ({ cachedScreenView: () => undefined, subscribeScreenView: () => () => {},
    readScreenView: async () => ({ context: { seasonId: 'season' }, player: { id: 'target', display_name: 'IR target', injury_status: mocks.injury, years_exp: mocks.years, career_regular_season_games: mocks.games },
        roster: await mocks.read(), priority: 1, clearsAt: null, transactionState: null, members: [{ id: 'member', user_id: 'user' }], claims: [], taxiExitIds: [...mocks.exits] }),
}) })
vi.mock('@/lib/shared/season', () => ({ getCurrentSeasonId: async () => 'season' }))

const mocks = vi.hoisted(() => ({ claim: vi.fn(), check: vi.fn(), members: vi.fn(), read: vi.fn(), injury: null as string | null, size: 1, years: 2, games: 64 as number | null, exits: new Set<string>(), epoch: 0, alert: vi.fn(), params: {} as { dropPlayerId?: string; destination?: string } }))
vi.mock('@/lib/window-dimensions', () => ({ useWindowDimensions: () => ({ width: 402, height: 874 }) }))
vi.mock('@/components/ui/MaterialIcons', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ default: mockHost('Icon') }) })
vi.mock('@/lib/navigation', () => ({ Stack: { Screen: () => null }, useLocalSearchParams: () => ({ playerId: 'target', ...mocks.params }), useRouter: () => ({ replace: vi.fn() }) }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'user' } }) }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({ current: { id: 'member' }, currentLeague: { id: 'league', roster_size: mocks.size, ir_slots: 1, taxi_slots: 1, status: 'active' } }) }))
vi.mock('@/hooks/use-online-status', () => ({ useOnlineStatus: () => true }))
vi.mock('@/components/ui/useGoBack', () => ({ useGoBack: () => vi.fn() }))
vi.mock('@/components/ui', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ LoadingState: mockHost('LoadingState'), usePageMetrics: () => ({ padX: 16, usableWidth: 370 }), PageHeader: ({ actions }: { actions: React.ReactNode }) => React.createElement(mockHost('Header'), null, actions) }) })
vi.mock('@/components/ui/ScreenFrame', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ ScreenFrame: mockHost('ScreenFrame') }) })
vi.mock('@/components/Avatar', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Avatar: mockHost('Avatar') }) })
vi.mock('@/components/EmptyState', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ EmptyState: mockHost('EmptyState'), StatusEmptyState: mockHost('StatusEmptyState') }) })
vi.mock('@/lib/league', () => ({ getLeagueMembers: mocks.members }))
vi.mock('@/lib/roster', () => ({ getRoster: mocks.read, getTaxiExitPlayerIds: async () => mocks.exits }))
vi.mock('@/lib/players', async () => { return ({ getPlayer: async () => ({ id: 'target', display_name: 'IR target', injury_status: mocks.injury, years_exp: mocks.years, career_regular_season_games: mocks.games }) }) })
vi.mock('@/lib/waivers', () => ({ claimProcessDateLabel: () => 'Tomorrow', claimProcessTimeLabel: () => 'tomorrow', getMyWaiverPriority: async () => 1, scheduledClaimLabel: () => 'Tomorrow', getWaiverClearsAt: async () => null, checkRosterHold: mocks.check, submitWaiverClaim: mocks.claim }))
vi.mock('@/lib/roster-add-flow', () => ({ loadAddLimitState: async () => null }))
vi.mock('@/lib/format', () => ({ isIneligibleIR: () => false, playerHeadshotUrl: () => null }))
vi.mock('@/lib/alert', () => ({ showAlert: mocks.alert, showSuccess: vi.fn(), confirmAction: vi.fn() }))
vi.mock('@/lib/persistent-cache', () => ({ readPersistentCache: () => null, writePersistentCache: vi.fn() }))
vi.mock('@/components/league/draft-room/useDraftActivity', () => { const gate = { canRead: () => true, canAct: () => true, capture: () => 0, isCurrent: () => true, markReady: vi.fn(), blockActions: vi.fn() }; return { useDraftActivity: () => ({ ...gate, epoch: mocks.epoch }) } })
vi.mock('@/components/IRResolutionModal', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ IRResolutionModal: mockHost('IRResolutionModal') }) })
let screen: RenderResult
/** Opens the form on the facts as they now are. Changing them under an open form is a live change, which waits for an answer. */
async function reopen() {
    await act(async () => screen.unmount())
    await act(async () => { screen = render(React.createElement(ClaimPlayerScreen)) })
}
const toggle = () => screen.baseElement.querySelector<HTMLElement>('[aria-label="Place on taxi"]')!
const submit = () => elements(screen.baseElement).filter(node => node.tagName === 'BUTTON' && node.getAttribute('aria-label') === 'Submit waiver claim')[0]
beforeEach(async () => {
    vi.clearAllMocks(); mocks.injury = null; mocks.epoch = 0; mocks.size = 1; mocks.games = 64; mocks.years = 2; mocks.exits = new Set(); mocks.params = {}
    mocks.members.mockResolvedValue([{ id: 'member', user_id: 'user' }])
    mocks.check.mockReset().mockResolvedValue([])
    mocks.claim.mockResolvedValue(undefined)
    mocks.read.mockResolvedValue([rosterPlayer()])
    await act(async () => { screen = render(React.createElement(ClaimPlayerScreen)) })
})
afterEach(async () => { await act(async () => screen.unmount()) })

it('sends a claim as submitted, and keeps its choices still while membership is pending', async () => {
    mocks.injury = 'Out'; mocks.epoch += 1
    await act(async () => screen.rerender(React.createElement(ClaimPlayerScreen)))
    const members = Promise.withResolvers<{ id: string; user_id: string }[]>()
    mocks.members.mockReturnValueOnce(members.promise)
    await act(async () => { fireEvent.click(submit()) })
    const drop = screen.getByLabelText('Select Player A to drop')
    await act(async () => fireEvent.click(drop))
    expect(drop.getAttribute('aria-selected')).toBe('false')
    await act(async () => { members.resolve([{ id: 'member', user_id: 'user' }]) })
    expect(mocks.claim).toHaveBeenCalledExactlyOnceWith('member', 'league', 'target', undefined, { bidAmount: 0, toIr: true, toTaxi: false })
})

it('holds Submit while the hold check for a replacement drop or destination is pending', async () => {
    mocks.injury = 'Out'; mocks.epoch += 1
    await act(async () => screen.rerender(React.createElement(ClaimPlayerScreen)))
    const check = Promise.withResolvers<[]>()
    mocks.check.mockReturnValueOnce(check.promise)
    await act(async () => fireEvent.click(screen.getByLabelText('Select Player A to drop')))
    expect((submit() as HTMLButtonElement).disabled).toBe(true)
    await act(async () => { check.resolve([]) })
    const taxi = Promise.withResolvers<[]>()
    mocks.check.mockReturnValueOnce(taxi.promise)
    await act(async () => setSwitch(toggle(), true))
    expect(mocks.check).toHaveBeenLastCalledWith('member', expect.objectContaining({ toIr: false, toTaxi: true, dropPlayerIds: [] }))
    expect((submit() as HTMLButtonElement).disabled).toBe(true)
    await act(async () => { taxi.resolve([]) })
    await act(async () => fireEvent.click(submit()))
    expect(mocks.claim).toHaveBeenCalledExactlyOnceWith('member', 'league', 'target', undefined, { bidAmount: 0, toIr: false, toTaxi: true })
})

it('defaults a full-roster eligible claim to taxi and sends its destination', async () => {
    expect(isSwitchOn(toggle())).toBe(true)
    await act(async () => fireEvent.click(submit()))
    expect(mocks.claim).toHaveBeenCalledWith('member', 'league', 'target', undefined, { bidAmount: 0, toTaxi: true })
})
it('defaults taxi off with active room and preserves the owner choice on refresh', async () => {
    mocks.size = 2; mocks.epoch += 1
    await act(async () => screen.rerender(React.createElement(ClaimPlayerScreen)))
    expect(isSwitchOn(toggle())).toBe(false)
    await act(async () => setSwitch(toggle(), true))
    mocks.epoch += 1
    await act(async () => screen.rerender(React.createElement(ClaimPlayerScreen)))
    expect(isSwitchOn(toggle())).toBe(true)
    await act(async () => fireEvent.click(submit()))
    expect(mocks.claim.mock.calls[0][4]).toEqual({ bidAmount: 0, toTaxi: true })
})
it('keeps IR and taxi mutually exclusive, with IR first by default', async () => {
    mocks.injury = 'Out'; mocks.epoch += 1
    await act(async () => screen.rerender(React.createElement(ClaimPlayerScreen)))
    const ir = () => screen.baseElement.querySelector<HTMLElement>('[aria-label="Place on IR"]')!
    expect(isSwitchOn(ir())).toBe(true)
    expect(isSwitchOn(toggle())).toBe(false)
    await act(async () => setSwitch(toggle(), true))
    expect(isSwitchOn(ir())).toBe(false)
    await act(async () => fireEvent.click(submit()))
    expect(mocks.claim.mock.calls[0][4]).toEqual({ bidAmount: 0, toIr: false, toTaxi: true })
})
it.each(['unknown', '65 games', 'exit'])('omits taxi for %s', async reason => {
    if (reason === 'unknown') mocks.games = null
    if (reason === '65 games') mocks.games = 65
    if (reason === 'exit') mocks.exits.add('target')
    await reopen()
    expect([...screen.baseElement.querySelectorAll<HTMLElement>('[aria-label="Place on taxi"]')]).toHaveLength(0)
})


it('opens roster resolution before claiming with a locally ineligible taxi player', async () => {
    const taxi = rosterPlayer({ is_on_taxi: true })
    taxi.players = { ...taxi.players, years_exp: 2, career_regular_season_games: 65 }
    mocks.read.mockResolvedValue([taxi])
    await reopen()
    await act(async () => fireEvent.click(submit()))
    await act(async () => { await vi.dynamicImportSettled() })
    expect(mocks.claim).not.toHaveBeenCalled()
    expect(findMock(screen.baseElement, 'IRResolutionModal').props.ineligibleIR).toEqual([taxi])
})
it('opens roster resolution when a stale claim receives PA009', async () => {
    mocks.size = 2; mocks.epoch += 1
    await act(async () => screen.rerender(React.createElement(ClaimPlayerScreen)))
    mocks.claim.mockRejectedValue({ code: 'PA009', message: 'Server taxi problem' })
    await act(async () => fireEvent.click(submit()))
    await act(async () => { await vi.dynamicImportSettled() })
    expect(findMock(screen.baseElement, 'IRResolutionModal').props.serverMessage).toBe('Server taxi problem')
})

it('offers a full Taxi slot after selecting its own Taxi drop', async () => {
    const taxi = rosterPlayer({ id: 'taxi-row', is_on_taxi: true })
    taxi.players = { ...taxi.players, id: 'taxi-player', display_name: 'Taxi Drop', years_exp: 0, career_regular_season_games: 0 }
    mocks.read.mockResolvedValue([rosterPlayer(), taxi])
    await reopen()
    expect([...screen.baseElement.querySelectorAll<HTMLElement>('[aria-label="Place on taxi"]')]).toHaveLength(0)
    const drop = findByLabel(screen.baseElement, 'Select Taxi Drop to drop')
    expect(drop).toBeDefined()
    expect(screen.baseElement.textContent).toContain('Taxi')
    await act(async () => await press(drop))
    expect(isSwitchOn(toggle())).toBe(true)
    expect(findAllByLabel(screen.baseElement, 'Select Taxi Drop to drop').length).toBeGreaterThan(0)
    await act(async () => fireEvent.click(submit()))
    expect(mocks.claim).toHaveBeenCalledWith('member', 'league', 'target', 'taxi-player', { bidAmount: 0, toTaxi: true })
})

it('blocks an ineligible Taxi replacement drop, leaving a claim without a drop', async () => {
    const taxi = rosterPlayer({ id: 'taxi-row', is_on_taxi: true })
    taxi.players = { ...taxi.players, id: 'taxi-player', display_name: 'Taxi Drop', years_exp: 0, career_regular_season_games: 0 }
    mocks.games = 65; mocks.read.mockResolvedValue([rosterPlayer(), taxi])
    await reopen()
    const drop = findByLabel(screen.baseElement, 'Select Taxi Drop to drop')
    expect(hintOf(drop)).toBe('Dropping Taxi Drop does not make room for IR target.')
    await act(async () => await press(drop))
    expect(mocks.alert).toHaveBeenCalledWith('No room', 'Dropping Taxi Drop does not make room for IR target.')
    expect(a11yState(findByLabel(screen.baseElement, 'Select Taxi Drop to drop')).selected).toBe(false)
    expect([...screen.baseElement.querySelectorAll<HTMLElement>('[aria-label="Place on taxi"]')]).toHaveLength(0)
    await act(async () => fireEvent.click(submit()))
    expect(mocks.claim).toHaveBeenCalledExactlyOnceWith('member', 'league', 'target', undefined, { bidAmount: 0 })
})

it.each(['taxi', 'ir'] as const)('prefills a quick-add claim with its %s drop and destination', async destination => {
    const drop = rosterPlayer({ id: 'prefilled-row', is_on_taxi: destination === 'taxi', is_on_ir: destination === 'ir' })
    drop.players = { ...drop.players, id: 'prefilled-player', years_exp: 0, injury_status: 'Out' }
    mocks.injury = 'Out'; mocks.params = { dropPlayerId: 'prefilled-player', destination }
    mocks.read.mockResolvedValue([rosterPlayer(), drop]); mocks.epoch += 1
    await act(async () => screen.rerender(React.createElement(ClaimPlayerScreen)))
    expect(isSwitchOn(findByLabel(screen.baseElement, destination === 'ir' ? 'Place on IR' : 'Place on taxi'))).toBe(true)
    await act(async () => fireEvent.click(submit()))
    expect(mocks.claim).toHaveBeenCalledExactlyOnceWith('member', 'league', 'target', 'prefilled-player', {
        bidAmount: 0, toIr: destination === 'ir', toTaxi: destination === 'taxi',
    })
})

it('keeps the selected Taxi replacement after older SQL rejects the inactive drop', async () => {
    const taxi = rosterPlayer({ id: 'taxi-row', is_on_taxi: true })
    taxi.players = { ...taxi.players, id: 'taxi-player', display_name: 'Taxi Drop', years_exp: 0 }
    mocks.read.mockResolvedValue([rosterPlayer(), taxi]); mocks.epoch += 1
    await act(async () => screen.rerender(React.createElement(ClaimPlayerScreen)))
    const drop = () => findByLabel(screen.baseElement, 'Select Taxi Drop to drop')
    await act(async () => await press(drop()))
    mocks.claim.mockRejectedValueOnce({ code: 'P0001', message: 'Drop player must be on your active roster.' })
    await act(async () => fireEvent.click(submit()))
    expect(mocks.claim).toHaveBeenCalledTimes(1)
    expect(mocks.alert).toHaveBeenCalledWith('Error', 'Drop player must be on your active roster.')
    expect(a11yState(drop()).selected).toBe(true)
    expect(isSwitchOn(toggle())).toBe(true)
})

it('uses an Active drop for Active placement and clears it when choosing Taxi instead', async () => {
    expect(isSwitchOn(toggle())).toBe(true)
    const drop = findByLabel(screen.baseElement, 'Select Player A to drop')
    await act(async () => await press(drop))
    expect(isSwitchOn(toggle())).toBe(false)
    await act(async () => setSwitch(toggle(), true))
    await act(async () => fireEvent.click(submit()))
    expect(mocks.claim).toHaveBeenCalledExactlyOnceWith('member', 'league', 'target', undefined, { bidAmount: 0, toTaxi: true })
})

it('keeps a missing prefilled drop blocked across retries', async () => {
    mocks.params = { dropPlayerId: 'departed-player', destination: 'taxi' }; mocks.epoch += 1
    await act(async () => screen.rerender(React.createElement(ClaimPlayerScreen)))
    expect((submit() as HTMLButtonElement).disabled).toBe(true)
    await act(async () => fireEvent.click(screen.baseElement.querySelector<HTMLElement>('[aria-label="Retry waiver claim load"]')!))
    expect((submit() as HTMLButtonElement).disabled).toBe(true)
    await act(async () => fireEvent.click(submit()))
    expect(mocks.claim).not.toHaveBeenCalled()
})

it('allows a claim whose chosen drop is the only illegal player', async () => {
    const taxi = rosterPlayer({ id: 'taxi-row', is_on_taxi: true })
    taxi.players = { ...taxi.players, id: 'taxi-player', display_name: 'Taxi Drop', years_exp: 2, career_regular_season_games: 65 }
    mocks.read.mockResolvedValue([rosterPlayer(), taxi]); mocks.epoch += 1
    await act(async () => screen.rerender(React.createElement(ClaimPlayerScreen)))
    await act(async () => await press(findByLabel(screen.baseElement, 'Select Taxi Drop to drop')))
    await act(async () => fireEvent.click(submit()))
    await act(async () => { await vi.dynamicImportSettled() })
    expect(findAllMocks(screen.baseElement, 'IRResolutionModal')).toHaveLength(0)
    expect(mocks.claim).toHaveBeenCalledExactlyOnceWith('member', 'league', 'target', 'taxi-player', expect.any(Object))
})

it('still opens roster resolution when another player is illegal', async () => {
    const taxi = rosterPlayer({ id: 'taxi-row', is_on_taxi: true })
    taxi.players = { ...taxi.players, id: 'taxi-player', display_name: 'Taxi Drop', years_exp: 2, career_regular_season_games: 65 }
    const ir = rosterPlayer({ id: 'ir-row', is_on_ir: true })
    ir.players = { ...ir.players, id: 'ir-player', display_name: 'Healthy IR', injury_status: null }
    mocks.read.mockResolvedValue([taxi, ir]); mocks.size = 2; mocks.epoch += 1
    await act(async () => screen.rerender(React.createElement(ClaimPlayerScreen)))
    await act(async () => await press(findByLabel(screen.baseElement, 'Select Taxi Drop to drop')))
    await act(async () => fireEvent.click(submit()))
    await act(async () => { await vi.dynamicImportSettled() })
    expect(mocks.claim).not.toHaveBeenCalled()
    expect(findMock(screen.baseElement, 'IRResolutionModal').props.ineligibleIR).toEqual([taxi, ir])
})

it('keeps the active limit problem when the chosen drop is Active', async () => {
    const extra = rosterPlayer({ id: 'extra-row' })
    extra.players = { ...extra.players, id: 'extra-player', display_name: 'Extra Active' }
    mocks.read.mockResolvedValue([rosterPlayer(), extra]); mocks.games = 65
    await reopen()
    await act(async () => await press(findByLabel(screen.baseElement, 'Select Extra Active to drop')))
    await act(async () => fireEvent.click(submit()))
    await act(async () => { await vi.dynamicImportSettled() })
    expect(mocks.claim).not.toHaveBeenCalled()
    expect(findAllMocks(screen.baseElement, 'IRResolutionModal')).toHaveLength(1)
})
