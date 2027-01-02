// @vitest-environment happy-dom
import React from 'react'
import { act, fireEvent, type RenderResult } from '@testing-library/react'
import { renderDetached } from '@/tests/helpers/detached-render'
import { a11yState, labelOf, press, elements } from '@/tests/helpers/dom-tree'
import { findAllMocks } from '@/tests/helpers/mock-host'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ClaimPlayerScreen from '@/components/screens/modals/claim-player'
import { LeaguePlayoffs } from '@/components/league/LeaguePlayoffs'
import type { StandingRow } from '@/lib/scoring'
import { setSessionOwner } from '@/lib/session-cache-registry'

vi.mock('@/lib/cache/screen-cache', () => ({ cachedScreenView: () => undefined, subscribeScreenView: () => () => {},
    readScreenView: async () => ({ context: { seasonId: 'season' }, player: await state.player(), roster: await state.roster(), priority: 1, clearsAt: null,
        transactionState: { weeklyAddCount: 0, weeklyAddLimit: 7, waiverMode: 'faab', faabBalance: 100 }, members: await state.members(), claims: [], taxiExitIds: [] }),
}))
vi.mock('@/lib/shared/season', () => ({ getCurrentSeasonId: async () => 'season' }))

const state = vi.hoisted(() => ({
    user: { id: 'actor' }, member: { id: 'member' }, league: { id: 'league', roster_size: 1, ir_slots: 2, taxi_slots: 0, waiver_mode: 'faab' },
    visible: true, online: true,
    player: vi.fn(), roster: vi.fn(), members: vi.fn(), claim: vi.fn(), bracket: vi.fn(),
    back: vi.fn(), replace: vi.fn(),
}))
vi.mock('@/lib/window-dimensions', () => ({ useWindowDimensions: () => ({ width: 1200, height: 900 }) }))
vi.mock('@/lib/navigation', () => ({ useIsFocused: () => true, Stack: { Screen: () => null }, useLocalSearchParams: () => ({ playerId: 'target' }),
    useRouter: () => ({ replace: state.replace }) }))
vi.mock('@/components/ui/MaterialIcons', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ default: mockHost('Icon') }) })
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: state.user }) }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({ current: state.member, currentLeague: state.league }) }))
vi.mock('@/hooks/use-online-status', () => ({ useOnlineStatus: () => state.online }))
vi.mock('@/components/ui/useGoBack', () => ({ useGoBack: () => state.back }))
vi.mock('@/components/ui', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({
    LoadingState: mockHost('LoadingState'), usePageMetrics: () => ({ padX: 16, usableWidth: 1200 }),
    PageHeader: ({ actions }: { actions: React.ReactNode }) => React.createElement(mockHost('Header'), null, actions),
}) })
vi.mock('@/components/ui/ScreenFrame', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ ScreenFrame: mockHost('ScreenFrame') }) })
vi.mock('@/components/ui/ModalScreen', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ ModalScreen: mockHost('ModalScreen') }) })
vi.mock('@/components/Avatar', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Avatar: mockHost('Avatar') }) })
vi.mock('@/components/EmptyState', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ EmptyState: mockHost('EmptyState'), StatusEmptyState: mockHost('StatusEmptyState') }) })
vi.mock('@/components/IRResolutionModal', () => ({ IRResolutionModal: () => null }))
vi.mock('@/lib/league', () => ({ getLeagueMembers: state.members }))
vi.mock('@/lib/roster', () => ({ getRoster: state.roster }))
vi.mock('@/lib/players', () => ({ getPlayer: state.player }))
vi.mock('@/lib/bracket', () => ({ getPlayoffBracket: state.bracket }))
vi.mock('@/lib/waivers', () => ({
    claimProcessDateLabel: () => 'Tomorrow', claimProcessTimeLabel: () => 'tomorrow',
    getMyWaiverPriority: async () => 1, scheduledClaimLabel: () => 'Tomorrow', getWaiverClearsAt: async () => null, checkRosterHold: async () => [], submitWaiverClaim: state.claim,
}))
vi.mock('@/lib/roster-add-flow', () => ({ loadAddLimitState: async () => ({ weeklyAddCount: 0, weeklyAddLimit: 7, waiverMode: 'faab', faabBalance: 100 }) }))
vi.mock('@/lib/format', () => ({ isIneligibleIR: () => false, playerHeadshotUrl: () => null, formatAvgPoints: String, formatPoints: String }))
vi.mock('@/lib/pickup', async importOriginal => ({ ...await importOriginal<typeof import('@/lib/pickup')>(), addLimitSummary: () => '', reportPickupError: vi.fn() }))
vi.mock('@/hooks/use-add-limit-gate', () => ({ useAddLimitGate: () => ({ addBlockedReason: null, explainBlock: () => false }) }))
vi.mock('@/lib/alert', () => ({ showAlert: vi.fn(), showSuccess: vi.fn() }))


describe('mounted route resource ownership', () => {
    let screen: RenderResult | undefined
    beforeEach(() => {
        vi.clearAllMocks()
        setSessionOwner('actor')
        state.user = { id: 'actor' }
        state.member = { id: 'member' }
        state.league = { id: 'league', roster_size: 1, ir_slots: 2, taxi_slots: 0, waiver_mode: 'faab' }
        state.visible = true
        state.online = true
        const page = new EventTarget()
        Object.defineProperty(page, 'visibilityState', { get: () => state.visible ? 'visible' : 'hidden' })
        vi.stubGlobal('document', page)
        vi.stubGlobal('window', new EventTarget())
        vi.stubGlobal('navigator', { get onLine() { return state.online } })
        state.player.mockResolvedValue({ id: 'target', display_name: 'Claim target', nba_team: 'BOS', position: 'PG' })
        state.roster.mockResolvedValue([{ id: 'roster-drop', is_on_ir: false, is_on_taxi: false,
            players: { id: 'drop', display_name: 'Drop candidate', nba_team: 'LAL', position: 'PG' } }])
        state.members.mockImplementation(async () => [{ id: state.member.id, user_id: state.user.id }])
        state.claim.mockResolvedValue(undefined)
        state.bracket.mockResolvedValue(null)
    })
    afterEach(async () => {
        await act(async () => { screen?.unmount() })
        screen = undefined
        vi.unstubAllGlobals()
    })

    const control = (label: string) => elements(screen!.baseElement).find(node => node.getAttribute('aria-label') === label || labelOf(node) === label)!
    const rendered = () => screen!.baseElement.textContent

    it('preserves an unsent waiver bid and drop choice across same-owner membership refreshes', async () => {
        await act(async () => { screen = renderDetached(React.createElement(ClaimPlayerScreen)) })
        await act(async () => {
            fireEvent.change(control('FAAB bid amount'), { target: { value: '37' } })
            press(control('Select Drop candidate to drop'))
        })
        state.member = { ...state.member }
        state.user = { ...state.user }
        state.league = { ...state.league }
        await act(async () => { screen!.rerender(React.createElement(ClaimPlayerScreen)) })
        expect(state.player).toHaveBeenCalledOnce()
        expect((control('FAAB bid amount') as HTMLInputElement).value).toBe('37')
        expect(a11yState(control('Select Drop candidate to drop')).selected).toBe(true)
        expect((control('Submit waiver claim') as HTMLButtonElement).disabled).toBe(false)
        expect(state.claim).not.toHaveBeenCalled()
        await act(async () => { await fireEvent.click(control('Submit waiver claim')) })
        expect(state.claim).toHaveBeenCalledWith('member', 'league', 'target', 'drop', { bidAmount: 37 })
    })

    it('keeps the unsent waiver form through one offline resume read', async () => {
        await act(async () => { screen = renderDetached(React.createElement(ClaimPlayerScreen)) })
        await act(async () => {
            fireEvent.change(control('FAAB bid amount'), { target: { value: '37' } })
            press(control('Select Drop candidate to drop'))
            state.online = false
            window.dispatchEvent(new Event('offline'))
        })
        expect(state.player).toHaveBeenCalledOnce()
        expect((control('Submit waiver claim') as HTMLButtonElement).disabled).toBe(true)
        await act(async () => { state.online = true; window.dispatchEvent(new Event('online')) })
        expect(state.player).toHaveBeenCalledTimes(2)
        expect((control('FAAB bid amount') as HTMLInputElement).value).toBe('37')
        expect(a11yState(control('Select Drop candidate to drop')).selected).toBe(true)
        expect((control('Submit waiver claim') as HTMLButtonElement).disabled).toBe(false)
        expect(state.claim).not.toHaveBeenCalled()
    })

    const standings: StandingRow[] = []
    const renderBracket = () => React.createElement(LeaguePlayoffs, { standings, playoffEntrants: 4 })

    const bracket = (team: string) => ({
        quarterfinals: [], semifinals: [], final: null,
        rounds: [{ number: 1, label: 'Championship', matchups: [{
            id: team, homeId: 'home', awayId: 'away', homeName: team, awayName: 'Opponent',
            homePoints: 100, awayPoints: 90, isFinalized: true, winnerId: 'home', weekNumber: 20,
        }] }],
    })

    it.each(['member', 'league'] as const)('rejects late playoff bracket data after the selected %s changes', async changed => {
        let resolveOld!: (value: ReturnType<typeof bracket>) => void
        state.bracket.mockReturnValueOnce(new Promise(resolve => { resolveOld = resolve }))
        await act(async () => { screen = renderDetached(renderBracket()) })
        if (changed === 'member') state.member = { id: 'replacement' }
        else state.league = { ...state.league, id: 'replacement' }
        state.bracket.mockResolvedValue(bracket('Current team'))
        await act(async () => { screen!.rerender(renderBracket()) })
        expect(state.bracket).toHaveBeenCalledTimes(2)
        expect(state.bracket).toHaveBeenLastCalledWith(state.league.id)
        expect(rendered()).toContain('Current team')
        await act(async () => { resolveOld(bracket('Previous team')) })
        expect(rendered()).toContain('Current team')
        expect(rendered()).not.toContain('Previous team')

        if (changed === 'member') state.member = { id: 'third' }
        else state.league = { ...state.league, id: 'third' }
        state.bracket.mockReturnValue(new Promise(() => {}))
        await act(async () => { screen!.rerender(renderBracket()) })
        expect(rendered()).not.toContain('Current team')
        expect(findAllMocks(screen!.baseElement, 'LoadingState')).toHaveLength(1)
    })

    it('rejects a hidden bracket reply and reads once when visible again', async () => {
        let resolveOld!: (value: ReturnType<typeof bracket>) => void
        state.bracket.mockReturnValueOnce(new Promise(resolve => { resolveOld = resolve }))
        await act(async () => { screen = renderDetached(renderBracket()) })
        await act(async () => { state.visible = false; document.dispatchEvent(new Event('visibilitychange')) })
        await act(async () => { resolveOld(bracket('Hidden reply')) })
        expect(rendered()).not.toContain('Hidden reply')
        expect(state.bracket).toHaveBeenCalledOnce()
        state.bracket.mockResolvedValue(bracket('Visible reply'))
        await act(async () => { state.visible = true; document.dispatchEvent(new Event('visibilitychange')) })
        expect(state.bracket).toHaveBeenCalledTimes(2)
        expect(rendered()).toContain('Visible reply')
    })
})
