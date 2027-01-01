// @vitest-environment happy-dom
import React from 'react'
import { act, render, fireEvent, type RenderResult } from '@testing-library/react'
import { elements, findAllByLabel, reactPropsOf } from '@/tests/helpers/dom-tree'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import ClaimPlayerScreen from '@/components/screens/modals/claim-player'
import { RosterHoldWarning } from '@/components/roster/RosterHoldWarning'
import { reportPickupError } from '@/lib/pickup'
import { RequestError } from '@/lib/shared/errors'
import { rosterPlayer } from './helpers/fixtures'

vi.mock('@/lib/cache/screen-cache', async () => { return ({ cachedScreenView: () => undefined, subscribeScreenView: () => () => {},
    readScreenView: async () => ({ context: { seasonId: 'season' }, player: { id: mocks.playerId, display_name: 'Target', injury_status: null },
        roster: await mocks.read(), priority: 1, clearsAt: null, transactionState: null, members: [{ id: mocks.memberId, user_id: 'user' }],
        claims: mocks.claimId ? [{ id: mocks.claimId, playerId: mocks.playerId, status: 'pending' }] : [], taxiExitIds: [] }),
}) })
vi.mock('@/lib/shared/season', () => ({ getCurrentSeasonId: async () => 'season' }))

const mocks = vi.hoisted(() => ({ claim: vi.fn(), edit: vi.fn(), claimId: '', memberId: 'member', playerId: 'target', online: true, read: vi.fn(), alert: vi.fn(), confirm: vi.fn(), checkRosterHold: vi.fn(), retract: vi.fn(), epoch: 0 }))
vi.mock('@/lib/window-dimensions', () => ({ useWindowDimensions: () => ({ width: 402, height: 874 }) }))
vi.mock('@/components/ui/MaterialIcons', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ default: mockHost('Icon') }) })
vi.mock('@/lib/navigation', () => ({ Stack: { Screen: () => null }, useLocalSearchParams: () => ({ playerId: mocks.playerId, claimId: mocks.claimId }), useRouter: () => ({ replace: vi.fn() }) }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'user' } }) }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({ current: { id: mocks.memberId }, currentLeague: { id: 'league', roster_size: 2, ir_slots: 1, taxi_slots: 0, status: 'active' } }) }))
vi.mock('@/hooks/use-online-status', () => ({ useOnlineStatus: () => mocks.online }))
vi.mock('@/components/ui/useGoBack', () => ({ useGoBack: () => vi.fn() }))
vi.mock('@/components/ui', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ LoadingState: mockHost('LoadingState'), usePageMetrics: () => ({ padX: 16, usableWidth: 370 }), PageHeader: ({ actions }: { actions: React.ReactNode }) => React.createElement(mockHost('Header'), null, actions) }) })
vi.mock('@/components/ui/ScreenFrame', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ ScreenFrame: mockHost('ScreenFrame') }) })
vi.mock('@/components/Avatar', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Avatar: mockHost('Avatar') }) })
vi.mock('@/components/EmptyState', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ EmptyState: mockHost('EmptyState'), StatusEmptyState: mockHost('StatusEmptyState') }) })
vi.mock('@/lib/league', () => ({ getLeagueMembers: async () => [{ id: mocks.memberId, user_id: 'user' }] }))
vi.mock('@/lib/roster', () => ({ getRoster: mocks.read }))
vi.mock('@/lib/players', async () => { return ({ getPlayer: async () => ({ id: 'target', display_name: 'Target', injury_status: null }) }) })
vi.mock('@/lib/waivers', () => ({ claimProcessDateLabel: () => 'Tomorrow', claimProcessTimeLabel: () => 'tomorrow', getMyWaiverPriority: async () => 1, scheduledClaimLabel: () => 'Tomorrow', getWaiverClearsAt: async () => null, submitWaiverClaim: mocks.claim, editWaiverClaim: mocks.edit, checkRosterHold: mocks.checkRosterHold,
    rosterHoldPartnerLabel: (names: string[]) => names.length === 0 ? '' : names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` }))
vi.mock('@/lib/trades', () => ({ undoTradeAcceptance: mocks.retract }))
vi.mock('@/lib/roster-add-flow', () => ({ loadAddLimitState: async () => null }))
vi.mock('@/lib/format', () => ({ isIneligibleIR: () => false, playerHeadshotUrl: () => null }))
vi.mock('@/lib/alert', () => ({ showAlert: mocks.alert, showSuccess: vi.fn(), confirmAction: mocks.confirm }))
vi.mock('@/lib/persistent-cache', () => ({ readPersistentCache: () => null, writePersistentCache: vi.fn() }))
vi.mock('@/components/league/draft-room/useDraftActivity', () => { const gate = { canRead: () => true, canAct: () => true, capture: () => 0, isCurrent: () => true, markReady: vi.fn(), blockActions: vi.fn() }; return { useDraftActivity: () => ({ ...gate, epoch: mocks.epoch }) } })
vi.mock('@/components/IRResolutionModal', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ IRResolutionModal: mockHost('IRResolutionModal') }) })

const conflict = {
    tradeId: 'trade-1',
    version: 2,
    holderTeamName: 'Team A',
    partnerTeamNames: ['Team B'],
    canWithdraw: true,
    message: 'Your accepted trade with Team B needs this roster spot. Add a drop or undo your acceptance.',
}
let screen: RenderResult | undefined
const submit = () => elements(screen!.baseElement).filter(node => node.tagName === 'BUTTON' && node.getAttribute('aria-label') === 'Submit waiver claim')[0]
const flush = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) }) }

beforeEach(() => {
    vi.clearAllMocks()
    mocks.claimId = ''
    mocks.playerId = 'target'
    mocks.memberId = 'member'
    mocks.online = true
    mocks.epoch = 0
    mocks.read.mockResolvedValue([rosterPlayer()])
    mocks.checkRosterHold.mockReset().mockResolvedValue([])
    mocks.retract.mockResolvedValue(undefined)
    mocks.confirm.mockImplementation((_title, _message, onConfirm) => onConfirm())
})
afterEach(async () => { if (screen) await act(async () => { screen?.unmount() }); screen = undefined })

const claimScreen = () => React.createElement(ClaimPlayerScreen)
const action = () => screen!.getByLabelText(mocks.claimId ? 'Save waiver claim' : 'Submit waiver claim') as HTMLButtonElement
const click = (label: string) => act(async () => { fireEvent.click(screen!.getByLabelText(label)) })

it.each(['Submit', 'Save'])('gates %s from the first commit through drop changes and late hold replies', async label => {
    if (label === 'Save') mocks.claimId = 'pending'
    const first = Promise.withResolvers<typeof conflict[]>()
    const removed = Promise.withResolvers<typeof conflict[]>()
    mocks.checkRosterHold.mockReturnValueOnce(first.promise).mockResolvedValueOnce([]).mockReturnValueOnce(removed.promise)
    const write = mocks.claimId ? mocks.edit : mocks.claim
    const committed: boolean[] = []
    await act(async () => {
        screen = render(React.createElement(React.Profiler, { id: 'claim', onRender: () => {
            const button = document.querySelector<HTMLButtonElement>(`[aria-label="${label} waiver claim"]`)
            if (button) committed.push(button.disabled)
        } }, claimScreen()))
    })
    expect(committed).toContain(true)
    expect(committed).not.toContain(false)
    await act(async () => reactPropsOf(action()).onClick())
    expect(write).not.toHaveBeenCalled()
    await click('Select Player A to drop')
    expect(action().disabled).toBe(false)
    const oldClick = reactPropsOf(action()).onClick
    committed.length = 0
    await click('Select Player A to drop')
    await act(async () => { first.resolve([]) })
    expect(committed).not.toContain(false)
    await act(async () => oldClick())
    expect(write).not.toHaveBeenCalled()
    await act(async () => { removed.resolve([conflict]) })
    expect(action().disabled).toBe(true)
    expect(screen!.getByText(conflict.message)).toBeTruthy()
    await click('Select Player A to drop')
    await act(async () => { fireEvent.click(action()) })
    expect(write).toHaveBeenCalledOnce()
})

it('rechecks the current member and player on reconnect and ignores a superseded hold', async () => {
    const old = Promise.withResolvers<typeof conflict[]>()
    const fresh = Promise.withResolvers<typeof conflict[]>()
    mocks.checkRosterHold.mockReturnValueOnce(old.promise)
    await act(async () => { screen = render(claimScreen()) })
    mocks.memberId = 'next'
    await act(async () => screen!.rerender(claimScreen()))
    expect(mocks.checkRosterHold).toHaveBeenLastCalledWith('next', expect.objectContaining({ addPlayerId: 'target' }))
    mocks.playerId = 'other'
    await act(async () => screen!.rerender(claimScreen()))
    expect(mocks.checkRosterHold).toHaveBeenLastCalledWith('next', expect.objectContaining({ addPlayerId: 'other' }))
    mocks.online = false
    await act(async () => screen!.rerender(claimScreen()))
    expect(action().disabled).toBe(true)
    mocks.checkRosterHold.mockReturnValueOnce(fresh.promise)
    mocks.online = true
    await act(async () => screen!.rerender(claimScreen()))
    await act(async () => { old.resolve([conflict]) })
    expect(action().disabled).toBe(true)
    expect(screen!.queryByText(conflict.message)).toBeNull()
    await act(async () => { fresh.resolve([]) })
    await act(async () => { fireEvent.click(action()) })
    expect(mocks.claim).toHaveBeenCalledWith('next', 'league', 'other', undefined, { bidAmount: 0 })
})

it('retries a failed hold read and leaves a missing legacy endpoint to the server write', async () => {
    mocks.checkRosterHold.mockRejectedValueOnce(new Error('offline')).mockRejectedValueOnce(new RequestError('Not found', { status: 404 }))
    await act(async () => { screen = render(claimScreen()) })
    expect(action().disabled).toBe(true)
    await click('Retry waiver claim load')
    expect(mocks.checkRosterHold).toHaveBeenCalledTimes(2)
    expect(action().disabled).toBe(false)
    expect(mocks.claim).not.toHaveBeenCalled()
    mocks.claim.mockRejectedValueOnce(new RequestError(conflict.message, { code: 'roster_hold' }))
    mocks.checkRosterHold.mockResolvedValueOnce([conflict])
    const roster = Promise.withResolvers<ReturnType<typeof rosterPlayer>[]>()
    mocks.read.mockReturnValueOnce(roster.promise)
    await act(async () => { fireEvent.click(action()) })
    expect(mocks.alert).toHaveBeenCalledWith('Roster spot needed', conflict.message)
    expect(action().disabled).toBe(true)
    await act(async () => { roster.resolve([rosterPlayer()]) })
    expect(action().disabled).toBe(true)
    expect(screen!.getByText(conflict.message)).toBeTruthy()
})

it('shows each hold conflict inline and disables submit until it clears', async () => {
    mocks.checkRosterHold.mockResolvedValue([conflict])
    await act(async () => { screen = render(React.createElement(ClaimPlayerScreen)) })
    expect(screen!.baseElement.textContent).toContain(conflict.message)
    expect((submit() as HTMLButtonElement).disabled).toBe(true)
    expect(mocks.checkRosterHold).toHaveBeenCalledWith('member', { addPlayerId: 'target', dropPlayerIds: [], toIr: false, toTaxi: false })
})

it('undoes the acceptance, rechecks, and re-enables submit', async () => {
    mocks.checkRosterHold.mockResolvedValueOnce([conflict]).mockResolvedValue([])
    await act(async () => { screen = render(React.createElement(ClaimPlayerScreen)) })
    const undo = screen!.baseElement.querySelector<HTMLElement>('[aria-label="Undo acceptance of the trade with Team B"]')!
    await act(async () => { fireEvent.click(undo) })
    await flush()
    expect(mocks.confirm).toHaveBeenCalledWith('Undo acceptance',
        'Undo your acceptance of the trade with Team B? The offer stays open, other teams keep their answers, and you can accept again.',
        expect.any(Function), 'Undo acceptance')
    expect(mocks.retract).toHaveBeenCalledWith('trade-1', 'member', 2)
    expect(mocks.checkRosterHold).toHaveBeenCalledTimes(2)
    expect(screen!.baseElement.textContent).not.toContain(conflict.message)
    expect(screen!.baseElement.textContent).toContain('Acceptance undone. Your trade with Team B stays open.')
    expect((submit() as HTMLButtonElement).disabled).toBe(false)
})

it('names every trade partner in the confirmation and the notice', async () => {
    const many = { ...conflict, partnerTeamNames: ['jet lee', 'Justin', 'Castle'] }
    mocks.checkRosterHold.mockResolvedValueOnce([many]).mockResolvedValue([])
    await act(async () => { screen = render(React.createElement(ClaimPlayerScreen)) })
    await act(async () => { fireEvent.click(screen!.baseElement.querySelector<HTMLElement>('[aria-label="Undo acceptance of the trade with jet lee, Justin, Castle"]')!) })
    await flush()
    expect(mocks.confirm).toHaveBeenCalledWith('Undo acceptance',
        'Undo your acceptance of the trade with jet lee, Justin and Castle? The offer stays open, other teams keep their answers, and you can accept again.',
        expect.any(Function), 'Undo acceptance')
    expect(screen!.baseElement.textContent).toContain('Acceptance undone. Your trade with jet lee, Justin and Castle stays open.')
})

it('shows the server message when the undo fails', async () => {
    mocks.checkRosterHold.mockResolvedValue([conflict])
    mocks.retract.mockRejectedValue(new RequestError('You have not accepted this trade.'))
    await act(async () => { screen = render(React.createElement(ClaimPlayerScreen)) })
    await act(async () => { fireEvent.click(screen!.baseElement.querySelector<HTMLElement>('[aria-label="Undo acceptance of the trade with Team B"]')!) })
    await flush()
    expect(mocks.alert).toHaveBeenCalledWith('Error', 'You have not accepted this trade.')
    expect(screen!.baseElement.textContent).not.toContain('Acceptance undone')
})

it('offers the drop chooser as the other remedy', async () => {
    mocks.checkRosterHold.mockResolvedValue([conflict])
    await act(async () => { screen = render(React.createElement(ClaimPlayerScreen)) })
    const pick = screen!.baseElement.querySelector<HTMLElement>('[aria-label="Pick a drop for this pickup"]')!
    await act(async () => { fireEvent.click(pick) })
    expect(findAllByLabel(screen!.baseElement, 'Select Player A to drop')).toHaveLength(1)
})

it('omits Undo acceptance when the server rule does not allow it', async () => {
    mocks.checkRosterHold.mockResolvedValue([{ ...conflict, canWithdraw: false, message: 'Your accepted trade with Team B needs this roster spot. Add a drop.' }])
    await act(async () => { screen = render(React.createElement(ClaimPlayerScreen)) })
    expect([...screen!.baseElement.querySelectorAll<HTMLElement>('[aria-label="Undo acceptance of the trade with Team B"]')]).toHaveLength(0)
    expect([...screen!.baseElement.querySelectorAll<HTMLElement>('[aria-label="Pick a drop for this pickup"]')].length).toBeGreaterThan(0)
})

it('renders the warning component with its remedies', async () => {
    const onPickDrop = vi.fn(), onUndoAcceptance = vi.fn()
    await act(async () => {
        screen = render(React.createElement(RosterHoldWarning, { conflicts: [conflict], onPickDrop, onUndoAcceptance }))
    })
    expect(screen!.baseElement.textContent).toContain(conflict.message)
    await act(async () => { fireEvent.click(screen!.baseElement.querySelector<HTMLElement>('[aria-label="Pick a drop for this pickup"]')!) })
    await act(async () => { fireEvent.click(screen!.baseElement.querySelector<HTMLElement>('[aria-label="Undo acceptance of the trade with Team B"]')!) })
    expect(onPickDrop).toHaveBeenCalledOnce()
    expect(onUndoAcceptance).toHaveBeenCalledWith(conflict)
})

it('shows the server message for a roster_hold rejection', () => {
    const message = 'Your accepted trade with Team B needs this roster spot. Add a drop or undo your acceptance.'
    reportPickupError(new RequestError(message, { code: 'roster_hold' }))
    expect(mocks.alert).toHaveBeenCalledWith('Roster spot needed', message)
})
