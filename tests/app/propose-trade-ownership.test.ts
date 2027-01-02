// @vitest-environment happy-dom
import React from 'react'
import { act, render, type RenderResult, fireEvent } from '@testing-library/react'
import { a11yState, findAllByLabel, findAllByTestId, findByTestId, press, textHosts, reactPropsOf, findByLabel } from '@/tests/helpers/dom-tree'
import { findAllMocks, findMock, findMockByProps } from '@/tests/helpers/mock-host'
import { signInWithQueue } from '@/tests/helpers/queued-change'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { RosterPlayer } from '@/lib/roster'
import ProposeTradeScreen from '@/components/screens/modals/propose-trade'
import { RequestError, UNANSWERED } from '@/lib/shared/errors'
import { readTradeComposerDraft, saveTradeComposerDraft } from '@/lib/trade-composer-draft'
import { clearSessionCaches } from '@/lib/session-cache-registry'
import { notifyLeagueChange } from '@/lib/league-changes'
import { MAX_TRADE_FAAB_AMOUNT, MAX_TRADE_PARTICIPANTS } from '@pancake/core'

type MockTradeItem =
    | { kind: 'pick'; fromMemberId: string; toMemberId: string; pickId: string }
    | { kind: 'player'; fromMemberId: string; toMemberId: string; playerId: string }
    | { kind: 'faab'; fromMemberId: string; toMemberId: string; faabAmount: number }

const mocks = vi.hoisted(() => ({
    roster: [] as RosterPlayer[],
    preview: vi.fn(),
    userId: 'user-a',
    selectedAssetsAvailable: true,
    assetsLoaded: true,
    assetsReady: true,
    rosterError: null as string | null,
    retryComposer: vi.fn(),
    getCurrentSeasonId: vi.fn(),
    invalidateSeasonCache: vi.fn(),
    back: vi.fn(),
    confirmAction: vi.fn(),
    location: { key: 'first-visit', search: '' },
    context: {
        online: true,
        current: { id: 'member-a', team_name: 'Team A' },
        currentLeague: {
            id: 'league-a',
            status: 'active',
            trade_deadline: null as string | null,
            waiver_mode: 'faab',
            allow_inactive_trades: false,
            roster_size: 20,
            ir_slots: 2,
            taxi_slots: 3,
        },
    },
    selectAsset: vi.fn(), tradable: vi.fn(),
    getLeagueMembers: vi.fn(),
    getTradeById: vi.fn(),
    getOfferState: vi.fn(),
    push: vi.fn(),
    params: {} as Record<string, string | undefined>,
    participantIds: ['member-a', 'member-b'],
    prefillFromTrade: vi.fn(),
    prefillFromItems: vi.fn(),
    showAlert: vi.fn(),
    showSuccess: vi.fn(),
    hasCurrentChampion: vi.fn(),
    write: vi.fn(),
    submitMultiTeamTradeComposer: vi.fn(),
    submitTradeComposer: vi.fn(),
    setParticipantIds: vi.fn(),
    tradeItems: [] as MockTradeItem[],
}))

vi.mock('@/lib/window-dimensions', () => ({ useWindowDimensions: () => ({ width: 390, height: 844 }) }))
// Sheet renders through a DOM portal; this suite checks trade logic, so keep its rows inline as the mocked Modal did.
vi.mock('@/components/ui/Sheet', () => ({ Sheet: ({ children }: { children: unknown }) => children }))
vi.mock('expo-modules-core', () => ({ uuid: { v4: () => crypto.randomUUID() } }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: mocks.userId } }) }))
vi.mock('react-router', () => ({ useLocation: () => mocks.location }))
vi.mock('@/lib/navigation', () => ({
    useLocalSearchParams: () => mocks.params,
    useRouter: () => ({ back: mocks.back, push: mocks.push }),
}))
vi.mock('@/contexts/league-context', () => ({
    useLeagueContext: () => mocks.context,
}))
vi.mock('@/hooks/use-multi-team-trade-composer', async () => { return ({
    useMultiTeamTradeComposer: () => ({
        assetsReady: mocks.assetsReady,
        assetsLoaded: mocks.assetsLoaded,
        selectedAssetsAvailable: mocks.selectedAssetsAvailable,
        avgMap: new Map(),
        avgStatsMap: new Map(),
        buildMultiTeamItems: () => mocks.tradeItems,
        loadedParticipantKey: 'member-a,member-b',
        participantIds: mocks.participantIds,
        participantName: (id: string) => id,
        participantRosters: {
            'member-a': ['player-a', 'drop', 'keep-drop'].map(id => ({ players: { id, display_name: id, injury_status: 'Out' } })),
            'member-b': ['player-b', 'incoming-taxi', 'incoming-ir'].map(id => ({ players: { id, display_name: id, injury_status: 'Out' } })),
        },
        participantViews: mocks.participantIds.map((memberId) => ({ memberId, picks: memberId === 'member-b' ? [{ pickId: 'pick-via-c', seasonYear: 2028, round: 1, originalTeamName: 'Team C' }] : [], roster: (memberId === 'member-a' ? ['player-a', 'drop', 'keep-drop'] : ['player-b', 'incoming-taxi', 'incoming-ir']).map(id => ({ players: { id, display_name: id, eligible_positions: [], injury_status: 'Out' } })) })),
        prefillFromTrade: mocks.prefillFromTrade,
        prefillFromItems: mocks.prefillFromItems,
        reset: vi.fn(),
        retry: mocks.retryComposer,
        rosterError: mocks.rosterError,
        rosterLoading: false,
        selectParticipantAsset: mocks.selectAsset,
        removeParticipantAsset: vi.fn(),
        selectedParticipantIds: new Set(mocks.participantIds.slice(1)),
        setParticipantDestination: vi.fn(),
        setParticipantFaab: vi.fn(),
        setParticipantIds: mocks.setParticipantIds,
        setParticipantPickDestination: vi.fn(),
        setParticipantPlayerDestination: vi.fn(),
        toggleParticipant: vi.fn(),
        toggleParticipantPick: vi.fn(),
        toggleParticipantPlayer: vi.fn(),
    }),
}) })
vi.mock('@/hooks/use-dynasty-trade-analysis', () => ({
    useDynastyTradeAnalysis: () => ({ analysis: null, loading: false, error: null }),
}))
vi.mock('@/components/trades/TradeCard', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ TradeCard: mockHost('TradeCard'), TradeRouteOverview: mockHost('TradeRouteOverview') }) })
vi.mock('@/lib/trade-legality', () => ({ previewTradeLegality: mocks.preview }))
vi.mock('@/lib/supabase', () => ({ supabase: {} }))
vi.mock('@/lib/roster', () => ({ getRoster: async () => mocks.roster }))
vi.mock('@/lib/trade-analyzer-session', () => ({ takeTradeAnalyzerDraft: () => null }))
vi.mock('@/lib/trade-composer', async importOriginal => { return ({
    ...await importOriginal<typeof import('@/lib/trade-composer')>(),
    buildTwoTeamTradeComposerPayload: (items: MockTradeItem[]) => ({
        hasOffer: true,
        hasRequest: true,
        faabError: items.some((item) => item.kind === 'faab' && item.faabAmount > 1_000_000)
            ? 'FAAB amount cannot exceed 1,000,000.'
            : null,
        payload: { offerPlayerIds: ['player-a'], requestPlayerIds: ['player-b'], offerPickIds: [], requestPickIds: [],
            expiresAt: new Date(Date.now() + 3 * 86_400_000).toISOString() },
    }),
    getTradeComposerMode: (params: Record<string, string | undefined>) => ({
        mode: params.editTradeId ? 'edit' : params.counterTradeId ? 'counter' : 'propose',
        editTradeId: params.editTradeId ?? null,
        counterTradeId: params.counterTradeId ?? null,
        sourceTradeId: params.editTradeId ?? params.counterTradeId ?? null,
    }),
    prefillTradeComposerFromTrade: () => ({
        selectedRecipientId: 'member-b',
        notes: '',
        expirationDays: '3',
    }),
    submitMultiTeamTradeComposer: mocks.submitMultiTeamTradeComposer,
    submitTradeComposer: mocks.submitTradeComposer,
    tradeComposerSuccessCopy: () => ({ title: 'Sent', message: 'Trade sent.' }),
    tradeComposerTitle: () => 'Propose Trade',
    validateTradeExpirationDays: (value: string) => ({
        days: value === '' ? null : Number(value),
        error: null,
    }),
    validateTradeNotes: (value: string) => ({
        error: new TextEncoder().encode(value).length > 2_000
            ? 'Notes must contain at most 2000 UTF-8 bytes.'
            : null,
    }),
}) })
vi.mock('@/lib/shared/season', () => ({ invalidateSeasonCache: mocks.invalidateSeasonCache }))
vi.mock('@/lib/trades', () => ({
    getPicksForMembers: mocks.tradable,
    counterMultiTeamTrade: mocks.write,
    counterTrade: mocks.write,
    editMultiTeamTrade: mocks.write,
    editTrade: mocks.write,
    getCurrentSeasonId: mocks.getCurrentSeasonId,
    getTradeById: mocks.getTradeById,
    getOfferState: mocks.getOfferState,
    proposeMultiTeamTrade: mocks.write,
    proposeTrade: mocks.write,
}))
vi.mock('@/lib/alert', () => ({
    getErrorMessage: (error: unknown) => error instanceof Error ? error.message : String(error),
    confirmAction: mocks.confirmAction,
    showAlert: mocks.showAlert,
    showSuccess: mocks.showSuccess,
}))
vi.mock('@/lib/league', async importOriginal => ({
    ...await importOriginal<typeof import('@/lib/league')>(),
    fetchUserLeagues: async () => [{ id: mocks.context.current.id, leagues: mocks.context.currentLeague }],
    getLeagueMembers: mocks.getLeagueMembers,
    hasCurrentChampion: mocks.hasCurrentChampion,
}))
vi.mock('@/components/trades/TradeRosterPlanEditor', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ TradeRosterPlanEditor: mockHost('TradeRosterPlanEditor') }) })
vi.mock('@/components/trades/MultiTeamTradeBuilder', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ MultiTeamTradeBuilder: mockHost('MultiTeamTradeBuilder') }) })
vi.mock('@/components/trades/TradeAnalysisSummary', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ TradeAnalysisSummary: mockHost('TradeAnalysisSummary') }) })
vi.mock('@/components/EmptyState', () => ({ EmptyState: () => null }))
vi.mock('@/components/ui', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Button: mockHost('Button'), ErrorBanner: ({ message, onRetry }: { message: string; onRetry?: () => void }) => React.createElement('button', { type: 'button', 'aria-label': message, 'data-testid': 'error-banner', onClick: onRetry }, 'Retry'), PageHeader: ({ actions, onBack, backLabel }: { actions: React.ReactNode; onBack: () => void; backLabel: string }) => React.createElement('div', null, React.createElement('button', { 'aria-label': backLabel, onClick: onBack }), actions) }) })
vi.mock('@/components/ui/MaterialIcons', () => ({ default: () => null }))

vi.mock('@/components/IRResolutionModal', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ IRResolutionModal: mockHost('IRResolutionModal') }) })

const deferred = <Value,>() => {
    let resolve!: (value: Value) => void
    let reject!: (reason: unknown) => void
    const promise = new Promise<Value>((done, fail) => { resolve = done; reject = fail })
    return { promise, resolve, reject }
}

beforeEach(async () => {
    mocks.preview.mockResolvedValue([{ memberId: 'member-a', legal: true, reasons: [], error: null }])
    mocks.roster = []
    mocks.assetsLoaded = true
    mocks.assetsReady = true
    mocks.rosterError = null
    vi.clearAllMocks()
    mocks.userId = 'user-a'
    mocks.selectedAssetsAvailable = true
    mocks.getCurrentSeasonId.mockResolvedValue('season-a')
    mocks.tradable.mockResolvedValue({ 'member-b': [{ pickId: 'pick-via-c' }] })
    mocks.params = { recipientMemberId: 'member-b' }
    mocks.location = { key: 'first-visit', search: '' }
    mocks.context = {
        online: true,
        current: { id: 'member-a', team_name: 'Team A' },
        currentLeague: {
            id: 'league-a',
            status: 'active',
            trade_deadline: null,
            waiver_mode: 'faab',
            allow_inactive_trades: false,
            roster_size: 20,
            ir_slots: 2,
            taxi_slots: 3,
        },
    }
    mocks.getLeagueMembers.mockImplementation(async () => [{ id: mocks.context.current.id, user_id: mocks.userId, team_name: 'My team' }, { id: 'member-b', team_name: 'Team B' }])
    mocks.getTradeById.mockResolvedValue(null)
    mocks.getOfferState.mockResolvedValue({ status: 'pending', replacedByTradeId: null })
    mocks.participantIds = ['member-a', 'member-b']
    const composer = await vi.importActual<typeof import('@/lib/trade-composer')>('@/lib/trade-composer')
    mocks.submitMultiTeamTradeComposer.mockImplementation(composer.submitMultiTeamTradeComposer)
    mocks.submitTradeComposer.mockImplementation(composer.submitTradeComposer)
    mocks.write.mockReset().mockResolvedValue('offer')
    mocks.hasCurrentChampion.mockReset().mockResolvedValue(false)
    mocks.tradeItems = [
        { kind: 'player', fromMemberId: 'member-a', toMemberId: 'member-b', playerId: 'player-a' },
        { kind: 'player', fromMemberId: 'member-b', toMemberId: 'member-a', playerId: 'player-b' },
    ]
})

// The review waits 200ms before checking legality, and its send button stays disabled until that check returns.
// After a rejected send, Send stays disabled behind the error banner, so press its Retry first, as a person would.
const wait = async () => {
    await act(async () => { if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(250); else await new Promise(resolve => setTimeout(resolve, 250)) })
}
const afterLegalityCheck = async () => {
    await wait()
    const send = document.body.querySelector<HTMLButtonElement>('[data-testid="trade-confirm-submit"]')
    const retry = document.body.querySelector<HTMLElement>('[data-testid="error-banner"]')
    if (send?.disabled && retry) { await act(async () => { fireEvent.click(retry) }); await wait() }
}

// A counter read its offer once. When the sender edited or withdrew it, the old terms stayed up with Review and Send enabled.
it.each([
    ['edited', { status: 'edited', replacedByTradeId: 'new-offer' }, 'This offer changed.'],
    ['withdrawn', { status: 'withdrawn', replacedByTradeId: null }, 'This offer is no longer open.'],
])('stops a counter under review when its offer is %s', async (_change, offer, message) => {
    mocks.params = { counterTradeId: 'source' }
    mocks.getTradeById.mockResolvedValue({ id: 'source', isMultiTeam: false })
    const view = await act(async () => render(React.createElement(ProposeTradeScreen)))
    const button = (id: string) => findByTestId(view.baseElement, id) as HTMLButtonElement
    await act(async () => { await press(button('trade-submit')) })
    await afterLegalityCheck()
    expect(button('trade-confirm-submit').disabled).toBe(false)
    mocks.getOfferState.mockResolvedValue(offer)
    // An edit writes both trades and the activity log in one transaction, so its version names the topics in its scope.
    await act(async () => { notifyLeagueChange('league-a', { topic: 'version', scopes: null, version: '2',
        changes: [{ version: '2', topic: 'batch', scope: { topics: ['activity', 'trade'] }, created_at: '2026-10-27T10:00:00Z' }] }) })
    await wait()
    expect(button('trade-confirm-submit').disabled).toBe(true)
    expect(findByTestId(view.baseElement, 'trade-roster-status').textContent).toContain(message)
    await act(async () => { await press(findByLabel(view.baseElement, 'Close trade review')) })
    expect(button('trade-submit').disabled).toBe(true)
    // The editor scrolls past anything that appears inside it, so the reason belongs outside.
    expect(button('trade-editor').contains(view.getByText(new RegExp(`^${message}`)))).toBe(false)
    const reopen = view.queryByRole('button', { name: 'Reopen offer' })
    if (!offer.replacedByTradeId) expect(reopen).toBeNull()
    else {
        await act(async () => { fireEvent.click(reopen!) })
        expect(mocks.push).toHaveBeenCalledExactlyOnceWith('/trades?tab=offers&tradeId=new-offer')
    }
    expect(mocks.write).not.toHaveBeenCalled()
    view.unmount()
})

// Offer on a listed pick of the league's live draft opened an empty trade with nothing said about the pick.
it.each([['requestPickId', 'pick'], ['requestPlayerId', 'player']])('says when a listed %s cannot be requested', async (param, kind) => {
    mocks.params = { recipientMemberId: 'member-b', [param]: 'no-longer-tradeable' }
    mocks.tradeItems = []
    const view = await act(async () => render(React.createElement(ProposeTradeScreen)))
    const reason = view.getByRole('alert')
    expect(reason.textContent).toBe(`That ${kind} isn’t available from member-b.`)
    expect(findByTestId(view.baseElement, 'trade-editor').contains(reason)).toBe(false)
    expect(mocks.selectAsset).not.toHaveBeenCalled()
    mocks.tradeItems = [{ kind: 'player', fromMemberId: 'member-b', toMemberId: 'member-a', playerId: 'player-b' }]
    await act(async () => view.rerender(React.createElement(ProposeTradeScreen)))
    expect(view.queryByRole('alert')).toBeNull()
    view.unmount()
})

describe('propose trade async ownership', () => {
    it.each([['two', 'P0001'], ['multi', 'P0001'], ['two', 'PT001'], ['multi', 'PT001'], ['two', 'PA010'], ['multi', 'PA010']])('recovers %s-team proposal after a definite %s rejection', async (form, code) => {
        const send = form === 'multi' ? mocks.submitMultiTeamTradeComposer : mocks.submitTradeComposer
        if (form === 'multi') {
            mocks.participantIds = ['member-a', 'member-b', 'member-c']
            mocks.tradeItems = [
                { kind: 'player', fromMemberId: 'member-a', toMemberId: 'member-b', playerId: 'player-a' },
                { kind: 'player', fromMemberId: 'member-b', toMemberId: 'member-c', playerId: 'player-b' },
                { kind: 'player', fromMemberId: 'member-c', toMemberId: 'member-a', playerId: 'player-c' },
            ]
        }
        mocks.write.mockImplementation(async (_memberId, _leagueId, seasonId) => {
            if (seasonId === 'season-a') {
                throw new RequestError('No active season found.', { code })
            }
        })
        let renderer!: RenderResult
        await act(async () => { renderer = render(React.createElement(ProposeTradeScreen)); await Promise.resolve() })
        await act(async () => { await press(findByTestId(renderer.baseElement, 'trade-submit')) })
        await afterLegalityCheck()
        await act(async () => { await press(findByTestId(renderer.baseElement, 'trade-confirm-submit')) })
        const rejectedKey = send.mock.calls[0][0].requestId
        await act(async () => { renderer.rerender(React.createElement(ProposeTradeScreen)) })
        mocks.getCurrentSeasonId.mockResolvedValue('season-b')
        await afterLegalityCheck()
        await act(async () => { await press(findByTestId(renderer.baseElement, 'trade-confirm-submit')) })
        expect(mocks.getCurrentSeasonId).toHaveBeenCalledTimes(3)
        expect(mocks.invalidateSeasonCache).toHaveBeenCalledWith('league-a')
        expect(send.mock.calls[1][0].requestId).not.toBe(rejectedKey)
        expect(mocks.showSuccess).toHaveBeenCalledTimes(1)
        await act(async () => { renderer.unmount() })
    })

    it.each(['two', 'multi'])('regenerates %s-team expiration only after a definite expired-request rejection', async (form) => {
        const clock = vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000)
        const send = form === 'multi' ? mocks.submitMultiTeamTradeComposer : mocks.submitTradeComposer
        if (form === 'multi') {
            mocks.participantIds = ['member-a', 'member-b', 'member-c']
            mocks.tradeItems.push({ kind: 'player', fromMemberId: 'member-c', toMemberId: 'member-a', playerId: 'player-c' })
        }
        mocks.write.mockRejectedValueOnce(new Error('Connection lost before response'))
            .mockRejectedValueOnce(new RequestError('Trade expiration must be in the future.', { code: '22023' }))
            .mockResolvedValue(undefined)
        let renderer!: RenderResult
        try {
            await act(async () => { renderer = render(React.createElement(ProposeTradeScreen)); await Promise.resolve() })
            await act(async () => { await press(findByTestId(renderer.baseElement, 'trade-submit')) })
        await afterLegalityCheck()
            await act(async () => { await press(findByTestId(renderer.baseElement, 'trade-confirm-submit')) })
            const first = send.mock.calls[0][0]
            clock.mockReturnValue(1_800_000_000_000 + 4 * 86_400_000)
            await act(async () => { renderer.rerender(React.createElement(ProposeTradeScreen)) })
            await afterLegalityCheck()
            await act(async () => { await press(findByTestId(renderer.baseElement, 'trade-confirm-submit')) })
            expect(send.mock.calls[1][0]).toEqual(first)
            await act(async () => { renderer.rerender(React.createElement(ProposeTradeScreen)) })
            await afterLegalityCheck()
            await act(async () => { await press(findByTestId(renderer.baseElement, 'trade-confirm-submit')) })
            const final = send.mock.calls[2][0]
            expect(final.requestId).not.toBe(first.requestId)
            if (form === 'multi') expect(final.nowMs).toBe(Date.now())
            else expect(Date.parse(final.payload.expiresAt)).toBeGreaterThan(Date.now())
            expect(mocks.showSuccess).toHaveBeenCalledTimes(1)
        } finally {
            if (renderer) await act(async () => { renderer.unmount() })
            clock.mockRestore()
        }
    })

    it('retains a conflicting receipt instead of silently creating a second request', async () => {
        mocks.write.mockRejectedValue(new RequestError('This request key already belongs to different trade terms.', { code: '22023' }))
        let renderer!: RenderResult
        await act(async () => { renderer = render(React.createElement(ProposeTradeScreen)); await Promise.resolve() })
        await act(async () => { await press(findByTestId(renderer.baseElement, 'trade-submit')) })
        await afterLegalityCheck()
        await act(async () => { await press(findByTestId(renderer.baseElement, 'trade-confirm-submit')) })
        await act(async () => { renderer.rerender(React.createElement(ProposeTradeScreen)) })
        await afterLegalityCheck()
        await act(async () => { await press(findByTestId(renderer.baseElement, 'trade-confirm-submit')) })
        expect(mocks.submitTradeComposer.mock.calls[1][0]).toEqual(mocks.submitTradeComposer.mock.calls[0][0])
        await act(async () => { renderer.unmount() })
    })

    it('retains a request even when immediate failure batches away the busy render', async () => {
        mocks.write.mockRejectedValueOnce(new Error('Lost reply')).mockResolvedValue(undefined)
        let renderer!: RenderResult
        await act(async () => { renderer = render(React.createElement(ProposeTradeScreen)); await Promise.resolve() })
        await act(async () => { await press(findByTestId(renderer.baseElement, 'trade-submit')) })
        await afterLegalityCheck()
        await act(async () => { await press(findByTestId(renderer.baseElement, 'trade-confirm-submit')) })
        await afterLegalityCheck()
        await act(async () => { await press(findByTestId(renderer.baseElement, 'trade-confirm-submit')) })
        expect(mocks.submitTradeComposer.mock.calls[1][0]).toEqual(mocks.submitTradeComposer.mock.calls[0][0])
        await act(async () => { renderer.unmount() })
    })

    it('retries the same request and frozen terms after a lost reply, even when assets or trading change', async () => {
        const clock = vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000)
        mocks.write.mockRejectedValueOnce(new Error('Reply lost'))
        let renderer!: RenderResult
        try {
            await act(async () => { renderer = render(React.createElement(ProposeTradeScreen)); await Promise.resolve() })
            await act(async () => { await press(findByTestId(renderer.baseElement, 'trade-submit')) })
        await afterLegalityCheck()
            await act(async () => { await press(findByTestId(renderer.baseElement, 'trade-confirm-submit')) })
            const first = mocks.submitTradeComposer.mock.calls[0][0]
            expect(first.requestId).toMatch(/^[0-9a-f-]{36}$/)
            clock.mockReturnValue(1_800_001_000_000)
            mocks.selectedAssetsAvailable = false
            mocks.context.currentLeague.trade_deadline = '2000-01-01'
            mocks.getCurrentSeasonId.mockResolvedValue('season-b')
            await act(async () => { renderer.rerender(React.createElement(ProposeTradeScreen)) })
            expect((findByTestId(renderer.baseElement, 'trade-confirm-submit') as HTMLButtonElement).disabled).toBe(false)
            await afterLegalityCheck()
            await act(async () => { await press(findByTestId(renderer.baseElement, 'trade-confirm-submit')) })
            expect(mocks.submitTradeComposer.mock.calls[1][0]).toEqual(first)
            expect(mocks.getCurrentSeasonId).toHaveBeenCalledTimes(2)
            expect(mocks.showSuccess).toHaveBeenCalledTimes(1)
        } finally {
            if (renderer) await act(async () => { renderer.unmount() })
            clock.mockRestore()
        }
    })

    it('gives changed trade terms a new request after a failed send', async () => {
        mocks.write.mockRejectedValue(new Error('Reply lost'))
        let renderer!: RenderResult
        await act(async () => { renderer = render(React.createElement(ProposeTradeScreen)); await Promise.resolve() })
        await act(async () => { await press(findByTestId(renderer.baseElement, 'trade-submit')) })
        await afterLegalityCheck()
        await act(async () => { await press(findByTestId(renderer.baseElement, 'trade-confirm-submit')) })
        const firstId = mocks.submitTradeComposer.mock.calls[0][0].requestId
        mocks.tradeItems = [...mocks.tradeItems, { kind: 'faab', fromMemberId: 'member-a', toMemberId: 'member-b', faabAmount: 3 }]
        await act(async () => { renderer.rerender(React.createElement(ProposeTradeScreen)) })
        await afterLegalityCheck()
        await act(async () => { await press(findByTestId(renderer.baseElement, 'trade-confirm-submit')) })
        expect(mocks.submitTradeComposer.mock.calls[1][0].requestId).not.toBe(firstId)
        await act(async () => { renderer.unmount() })
    })

    it('does not replay a failed attempt under a different signed-in user', async () => {
        mocks.write.mockRejectedValue(new Error('Reply lost'))
        let renderer!: RenderResult
        await act(async () => { renderer = render(React.createElement(ProposeTradeScreen)); await Promise.resolve() })
        await act(async () => { await press(findByTestId(renderer.baseElement, 'trade-submit')) })
        await afterLegalityCheck()
        await act(async () => { await press(findByTestId(renderer.baseElement, 'trade-confirm-submit')) })
        mocks.userId = 'user-b'
        mocks.selectedAssetsAvailable = false
        await act(async () => { renderer.rerender(React.createElement(ProposeTradeScreen)) })
        expect((findByTestId(renderer.baseElement, 'trade-submit') as HTMLButtonElement).disabled).toBe(true)
        expect(mocks.submitTradeComposer).toHaveBeenCalledTimes(1)
        await act(async () => { renderer.unmount() })
    })

    it('keeps the multi-team expiration clock and item routes on retry', async () => {
        const clock = vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000)
        mocks.participantIds = ['member-a', 'member-b', 'member-c']
        mocks.tradeItems = [
            { kind: 'player', fromMemberId: 'member-a', toMemberId: 'member-b', playerId: 'player-a' },
            { kind: 'player', fromMemberId: 'member-b', toMemberId: 'member-c', playerId: 'player-b' },
            { kind: 'player', fromMemberId: 'member-c', toMemberId: 'member-a', playerId: 'player-c' },
        ]
        mocks.write.mockRejectedValueOnce(new Error('Reply lost')).mockResolvedValue(undefined)
        let renderer!: RenderResult
        try {
            await act(async () => { renderer = render(React.createElement(ProposeTradeScreen)); await Promise.resolve() })
            await act(async () => { await press(findByTestId(renderer.baseElement, 'trade-submit')) })
        await afterLegalityCheck()
            await act(async () => { await press(findByTestId(renderer.baseElement, 'trade-confirm-submit')) })
            const first = structuredClone(mocks.submitMultiTeamTradeComposer.mock.calls[0][0])
            clock.mockReturnValue(1_800_001_000_000)
            await act(async () => { renderer.rerender(React.createElement(ProposeTradeScreen)) })
            await afterLegalityCheck()
            await act(async () => { await press(findByTestId(renderer.baseElement, 'trade-confirm-submit')) })
            expect(mocks.submitMultiTeamTradeComposer.mock.calls[1][0]).toEqual(first)
            expect(first.nowMs).toBe(1_800_000_000_000)
            expect(first.requestId).toMatch(/^[0-9a-f-]{36}$/)
        } finally {
            if (renderer) await act(async () => { renderer.unmount() })
            clock.mockRestore()
        }
    })

    it('reviews a multi-team trade before confirming submission', async () => {
        mocks.participantIds = ['member-a', 'member-b', 'member-c']
        mocks.tradeItems = [
            { kind: 'player', fromMemberId: 'member-a', toMemberId: 'member-b', playerId: 'player-a' },
            { kind: 'player', fromMemberId: 'member-b', toMemberId: 'member-c', playerId: 'player-b' },
            { kind: 'player', fromMemberId: 'member-c', toMemberId: 'member-a', playerId: 'player-c' },
        ]
        let renderer!: RenderResult
        await act(async () => { renderer = render(React.createElement(ProposeTradeScreen)); await Promise.resolve() })

        const review = findByTestId(renderer.baseElement, 'trade-submit')
        expect(review.getAttribute('aria-label')).toBe('Review trade proposal')
        await act(async () => { await press(review) })
        expect(findAllByTestId(renderer.baseElement, 'trade-confirm-submit')).not.toHaveLength(0)
        expect(findAllByTestId(renderer.baseElement, 'trade-submit')).toHaveLength(0)
        expect(mocks.submitMultiTeamTradeComposer).not.toHaveBeenCalled()

        await afterLegalityCheck()
        await act(async () => { await press(findByTestId(renderer.baseElement, 'trade-confirm-submit')) })
        expect(mocks.submitMultiTeamTradeComposer).toHaveBeenCalledTimes(1)
        await act(async () => { renderer.unmount() })
    })

    it('groups the draft by receiving team above its value, and keeps the value under the review card', async () => {
        mocks.tradeItems = [
            { kind: 'player', fromMemberId: 'member-a', toMemberId: 'member-b', playerId: 'player-a' },
            { kind: 'player', fromMemberId: 'member-b', toMemberId: 'member-a', playerId: 'player-b' },
        ]
        let renderer!: RenderResult
        await act(async () => { renderer = render(React.createElement(ProposeTradeScreen)); await Promise.resolve() })

        const routes = findMock(renderer.baseElement, 'TradeRouteOverview')
        expect(routes.props.myMemberId).toBe('member-a')
        expect(routes.props.trade.routedItems.map((item: { playerId: string; fromMemberId: string; toMemberId: string }) => [item.playerId, item.fromMemberId, item.toMemberId]))
            .toEqual([['player-a', 'member-a', 'member-b'], ['player-b', 'member-b', 'member-a']])
        const lead = routes.parentElement!
        expect(findAllByTestId(lead, 'trade-value')).not.toHaveLength(0)
        expect([...lead.children].indexOf(routes)).toBeLessThan([...lead.children].findIndex(child => findAllByTestId(child, 'trade-value').length > 0))
        expect(findAllMocks(lead, 'MultiTeamTradeBuilder')).toHaveLength(0)

        await act(async () => { await press(findByTestId(renderer.baseElement, 'trade-submit')) })
        await afterLegalityCheck()
        const review = findByTestId(renderer.baseElement, 'trade-legality-screen')
        const card = findMock(review, 'TradeCard')
        expect(card.props.reviewMode).toBe('propose')
        const content = card.parentElement!
        const valueIndex = [...content.children].findIndex(child => findAllByTestId(child, 'trade-value').length > 0)
        expect(valueIndex).toBe([...content.children].indexOf(card) + 1)
        expect(findAllByLabel(review, 'Show trade value details')).toHaveLength(0)
        expect(mocks.submitTradeComposer).not.toHaveBeenCalled()
        await act(async () => { renderer.unmount() })
    })

    it.each([
        ['2-Team', MAX_TRADE_FAAB_AMOUNT, false],
        ['2-Team', MAX_TRADE_FAAB_AMOUNT + 1, true],
        ['Multi-Team', MAX_TRADE_FAAB_AMOUNT, false],
        ['Multi-Team', MAX_TRADE_FAAB_AMOUNT + 1, true],
    ] as const)('%s Send readiness for FAAB amount %i', async (mode, amount, disabled) => {
        if (mode === 'Multi-Team') {
            mocks.participantIds = ['member-a', 'member-b', 'member-c']
            mocks.tradeItems = [
                { kind: 'faab', fromMemberId: 'member-a', toMemberId: 'member-b', faabAmount: amount },
                { kind: 'player', fromMemberId: 'member-c', toMemberId: 'member-a', playerId: 'player-c' },
            ]
        } else {
            mocks.tradeItems = [
                { kind: 'faab', fromMemberId: 'member-a', toMemberId: 'member-b', faabAmount: amount },
                { kind: 'player', fromMemberId: 'member-b', toMemberId: 'member-a', playerId: 'player-b' },
            ]
        }
        let renderer!: RenderResult
        await act(async () => { renderer = render(React.createElement(ProposeTradeScreen)); await Promise.resolve() })

        expect((findByTestId(renderer.baseElement, 'trade-submit') as HTMLButtonElement).disabled).toBe(disabled)
        await act(async () => { renderer.unmount() })
    })

    it('disables a 13th participant selection at the 12-team boundary', async () => {
        mocks.participantIds = Array.from(
            { length: MAX_TRADE_PARTICIPANTS },
            (_, index) => index === 0 ? 'member-a' : `member-${index}`,
        )
        const candidateId = `member-${MAX_TRADE_PARTICIPANTS}`
        mocks.getLeagueMembers.mockResolvedValue([
            { id: 'member-a', user_id: 'user-a', team_name: 'My team' },
            ...mocks.participantIds.slice(1).map((id) => ({ id, team_name: id })),
            { id: candidateId, team_name: candidateId },
        ])
        let renderer!: RenderResult
        await act(async () => { renderer = render(React.createElement(ProposeTradeScreen)); await Promise.resolve() })

        expect((findByTestId(renderer.baseElement, 'trade-add-team') as HTMLButtonElement).disabled).toBe(true)
        const candidate = findByTestId(renderer.baseElement, `trade-participant-${candidateId}`)
        expect((candidate as HTMLButtonElement).disabled).toBe(true)
        expect(a11yState(candidate)).toEqual({ selected: false, disabled: true })
        await act(async () => { renderer.unmount() })
    })

    it.each([
        [2_000, false],
        [2_001, true],
    ])('sets Send readiness for %i note characters', async (length, disabled) => {
        let renderer!: RenderResult
        await act(async () => { renderer = render(React.createElement(ProposeTradeScreen)); await Promise.resolve() })

        const builder = findMockByProps(renderer.baseElement, { expirationDays: '3', notes: '' })
        await act(async () => { builder.props.onNotesChange('n'.repeat(length)) })

        expect((findByTestId(renderer.baseElement, 'trade-submit') as HTMLButtonElement).disabled).toBe(disabled)
        await act(async () => { renderer.unmount() })
    })

    it('announces the 100-item ceiling without disabling a valid boundary draft', async () => {
        mocks.tradeItems = Array.from({ length: 100 }, (_, index) => ({
            kind: 'player' as const,
            fromMemberId: index % 2 === 0 ? 'member-a' : 'member-b',
            toMemberId: index % 2 === 0 ? 'member-b' : 'member-a',
            playerId: `player-${index}`,
        }))
        let renderer!: RenderResult
        await act(async () => { renderer = render(React.createElement(ProposeTradeScreen)); await Promise.resolve() })

        const banner = findByTestId(renderer.baseElement, 'trade-item-limit')
        expect(banner.textContent).toBe('Trade item limit reached. Remove an item before selecting another.')
        expect((findByTestId(renderer.baseElement, 'trade-submit') as HTMLButtonElement).disabled).toBe(false)
        await act(async () => { renderer.unmount() })
    })

    it('announces an oversized draft and disables submission', async () => {
        mocks.tradeItems = Array.from({ length: 101 }, (_, index) => ({
            kind: 'player' as const,
            fromMemberId: index % 2 === 0 ? 'member-a' : 'member-b',
            toMemberId: index % 2 === 0 ? 'member-b' : 'member-a',
            playerId: `player-${index}`,
        }))
        let renderer!: RenderResult
        await act(async () => { renderer = render(React.createElement(ProposeTradeScreen)); await Promise.resolve() })

        const banner = findByTestId(renderer.baseElement, 'trade-item-limit')
        expect(banner.getAttribute('role')).toBe('alert')
        expect(banner.textContent).toBe('This trade has 101 items. Remove 1 to meet the 100-item limit.')
        expect((findByTestId(renderer.baseElement, 'trade-submit') as HTMLButtonElement).disabled).toBe(true)
        await act(async () => { renderer.unmount() })
    })

    it('does not show a source-trade error after the modal unmounts', async () => {
        const sourceTrade = deferred<never>()
        mocks.params = { editTradeId: 'trade-a' }
        mocks.getTradeById.mockReturnValue(sourceTrade.promise)
        let renderer!: RenderResult
        await act(async () => { renderer = render(React.createElement(ProposeTradeScreen)); await Promise.resolve() })
        await act(async () => { renderer.unmount() })
        await act(async () => { sourceTrade.reject(new Error('trade offline')); await sourceTrade.promise.catch(() => undefined) })

        expect(mocks.showAlert).not.toHaveBeenCalled()
    })

    const openSend = async (params: Record<string, string>) => {
        mocks.params = { recipientMemberId: 'member-b', ...params }
        const reply = deferred<string>()
        mocks.write.mockReturnValueOnce(reply.promise)
        const view = await act(async () => render(React.createElement(ProposeTradeScreen)))
        await act(async () => { await press(findByTestId(view.baseElement, 'trade-submit')) })
        await afterLegalityCheck()
        const button = (label: string) => act(async () => { fireEvent.click(findByLabel(view.baseElement, label)) })
        return { view, reply, button, send: () => act(async () => { fireEvent.click(findByTestId(view.baseElement, 'trade-confirm-submit')) }) }
    }

    it.each([['new offer', {}], ['edit', { editTradeId: 'sent' }], ['counter', { counterTradeId: 'received' }]] as [string, Record<string, string>][])(
        'leaves without asking to discard a %s being sent, then tells its result once', async (_kind, params) => {
            for (const sent of [true, false]) {
                vi.mocked(mocks.confirmAction).mockClear(); mocks.back.mockClear(); mocks.write.mockClear()
                const { view, reply, button, send } = await openSend(params)
                await send()
                expect(mocks.write).toHaveBeenCalledOnce()
                await button('Close trade review')
                await button('Cancel trade proposal')
                expect(mocks.confirmAction).not.toHaveBeenCalled()
                expect(mocks.back).toHaveBeenCalledOnce()
                view.unmount()
                await act(async () => { if (sent) reply.resolve('offer'); else reply.reject(new RequestError('Trading is closed.', { code: 'P0001' })) })
                expect(mocks.showSuccess.mock.calls).toEqual([['Sent', 'Trade sent.']])
                expect(mocks.showAlert.mock.calls.map(call => call[1])).toEqual(sent ? [] : ['Trading is closed.'])
                expect(mocks.write).toHaveBeenCalledOnce()
                expect(mocks.back).toHaveBeenCalledOnce()
            }
        })

    it('sends an offer once when the person returns to the form before it was sent', async () => {
        const first = await openSend({})
        const members = deferred<unknown[]>()
        mocks.getLeagueMembers.mockReturnValueOnce(members.promise)
        await first.send()
        first.view.unmount()
        expect(mocks.write).not.toHaveBeenCalled()
        const again = await act(async () => render(React.createElement(ProposeTradeScreen)))
        const send = findByTestId(again.baseElement, 'trade-submit') as HTMLButtonElement
        expect(send.textContent).toBe('Sending…')
        await act(async () => { await press(send) })
        await afterLegalityCheck()
        await act(async () => { members.resolve([{ id: 'member-a', user_id: 'user-a' }]); first.reply.resolve('offer'); await wait() })
        expect(mocks.write).toHaveBeenCalledOnce()
        expect(mocks.showSuccess).toHaveBeenCalledExactlyOnceWith('Sent', 'Trade sent.')
        expect(mocks.showAlert).not.toHaveBeenCalled()
        expect(mocks.back).toHaveBeenCalledOnce()
        again.unmount()
    })

    it('keeps the request of an offer whose server gave up, and sends the same one again', async () => {
        const { view, reply, send } = await openSend({})
        await send()
        await act(async () => { reply.reject(new RequestError('Function failed due to not having enough compute resources', { code: UNANSWERED, status: 503 })) })
        await send()
        const [first, second] = mocks.submitTradeComposer.mock.calls.map(call => call[0].requestId)
        expect([mocks.write.mock.calls.length, second]).toEqual([2, first])
        view.unmount()
    })

    it('never sends an offer whose try has ended through the try that came after it', async () => {
        vi.useFakeTimers()
        onTestFinished(() => { vi.useRealTimers() })
        const season = deferred<string>()
        mocks.getCurrentSeasonId.mockResolvedValueOnce('season-a').mockReturnValueOnce(season.promise)
        const { view, send } = await openSend({})
        mocks.write.mockReset().mockResolvedValue('offer')
        await send()
        await act(async () => { await vi.advanceTimersByTimeAsync(7 * 60_000) })
        expect(mocks.showAlert).toHaveBeenCalledExactlyOnceWith('Could not send the trade', 'The check before it took too long, so nothing was sent. Try again.')
        const confirm = findByTestId(view.baseElement, 'trade-confirm-submit') as HTMLButtonElement
        expect(confirm.disabled).toBe(false)
        const again = deferred<string>()
        mocks.write.mockReturnValueOnce(again.promise)
        await send()
        await act(async () => { season.resolve('season-a') })
        expect(mocks.write).toHaveBeenCalledOnce()
        await act(async () => { again.resolve('offer') })
        expect(mocks.write).toHaveBeenCalledOnce()
        expect(mocks.showAlert).toHaveBeenCalledOnce()
        expect(mocks.showSuccess).toHaveBeenCalledOnce()
        view.unmount()
    })

    it('sends nothing while it asks to discard, and sends again once that is declined', async () => {
        const { view, button } = await openSend({})
        const confirm = reactPropsOf(findByTestId(view.baseElement, 'trade-confirm-submit')).onClick
        await button('Close trade review')
        await button('Cancel trade proposal')
        expect(mocks.confirmAction.mock.calls.map(call => call[0])).toEqual(['Discard this trade?'])
        await act(async () => { void confirm() })
        expect(mocks.write).not.toHaveBeenCalled()
        mocks.confirmAction.mock.calls[0][5]()
        await act(async () => { void confirm() })
        expect(mocks.write).toHaveBeenCalledOnce()
        view.unmount()
    })

    it('does not offer to discard a trade that may already have been sent', async () => {
        const { view, reply, button, send } = await openSend({})
        await send()
        await act(async () => { reply.reject(new Error('Reply lost')) })
        await button('Close trade review')
        await button('Cancel trade proposal')
        expect(mocks.confirmAction.mock.calls.map(call => [call[0], call[3]])).toEqual([['Leave this trade?', 'Leave']])
        view.unmount()
    })

    it('tells a sent trade without leaving the league opened meanwhile', async () => {
        const submission = deferred<void>()
        mocks.write.mockReturnValue(submission.promise)
        let renderer!: RenderResult
        await act(async () => { renderer = render(React.createElement(ProposeTradeScreen)); await Promise.resolve() })
        const submit = findByTestId(renderer.baseElement, 'trade-submit')
        let pending!: Promise<void>
        await act(async () => { await press(submit); await Promise.resolve() })
        await afterLegalityCheck()
        await act(async () => { pending = press(findByTestId(renderer.baseElement, 'trade-confirm-submit')); await Promise.resolve() })
        mocks.context = {
        online: true,
            current: { id: 'member-c', team_name: 'Team C' },
            currentLeague: {
                id: 'league-c',
                status: 'active',
                trade_deadline: null,
                waiver_mode: 'faab',
            allow_inactive_trades: false,
            roster_size: 20,
            ir_slots: 2,
            taxi_slots: 3,
            },
        }
        await act(async () => { renderer.rerender(React.createElement(ProposeTradeScreen)); await Promise.resolve() })
        await act(async () => { submission.resolve(); await pending })

        expect(mocks.showSuccess).toHaveBeenCalledOnce()
        expect(mocks.back).not.toHaveBeenCalled()
        await act(async () => { renderer.unmount() })
    })
})

describe('unsent trade across a page reload', () => {
    const draftKey = 'pancake:trade-composer-draft'
    let stored: Map<string, string>
    beforeEach(() => {
        stored = new Map()
        vi.stubGlobal('sessionStorage', {
            get length() { return stored.size },
            key: (index: number) => [...stored.keys()][index] ?? null,
            getItem: (key: string) => stored.get(key) ?? null,
            setItem: (key: string, value: string) => { stored.set(key, value) },
            removeItem: (key: string) => { stored.delete(key) },
        })
    })
    afterEach(() => { vi.unstubAllGlobals() })

    const mount = async () => {
        let renderer!: RenderResult
        await act(async () => { renderer = render(React.createElement(ProposeTradeScreen)); await Promise.resolve() })
        return renderer
    }
    const builder = (renderer: RenderResult) => findMock(renderer.baseElement, 'MultiTeamTradeBuilder')
    const reload = async (renderer: RenderResult) => {
        await act(async () => { renderer.unmount() })
        return mount()
    }

    // A roster request must not reuse, rewrite or clear work from a previous trade, even for the same partner.
    it.each(['propose', 'edit', 'counter', 'multi'])('keeps a prior %s visit byte-for-byte through a pick request and discard', async kind => {
        const sourceTradeId = kind === 'edit' || kind === 'counter' ? 'trade-1' : null
        const mode = kind === 'multi' ? 'propose' : kind
        const prior = { ownerIdentity: 'user-a:league-a:member-a', seasonId: 'season-a', visit: 'earlier', mode, sourceTradeId,
            selectedRecipientId: kind === 'multi' ? null : 'member-b', multiTeamMode: kind === 'multi',
            participantIds: kind === 'multi' ? ['member-a', 'member-b', 'member-c'] : ['member-a', 'member-b'],
            items: [...mocks.tradeItems, { kind: 'faab', faabAmount: 11, fromMemberId: 'member-a', toMemberId: kind === 'multi' ? 'member-c' : 'member-b' }],
            notes: 'Hold until after the draft', expirationDays: '5', rosterPlan: { taxiPlayerIds: [], irPlayerIds: ['player-b'], dropPlayerIds: ['drop'] },
            rosterPlans: { 'member-b': { taxiPlayerIds: ['player-a'], irPlayerIds: [], dropPlayerIds: [] } },
            picker: { memberId: 'member-b', query: 'Brown', scrollTop: 92 } }
        const saved = JSON.stringify(prior)
        stored.set(draftKey, saved)
        const renderer = await mountRequest()
        expect(stored.get(draftKey)).toBe(saved)
        expect(builder(renderer).props.notes).toBe('')
        await act(async () => { builder(renderer).props.onNotesChange('Pick terms only') })
        expect(stored.get(draftKey)).toBe(saved)
        await act(async () => { await press(findByLabel(renderer.baseElement, 'Cancel trade proposal')) })
        await act(async () => { mocks.confirmAction.mock.calls[0][2]() })
        await act(async () => { renderer.unmount() })
        expect([...stored.values()]).toEqual([saved])
        expect(readTradeComposerDraft(prior.ownerIdentity, prior.visit, mode, sourceTradeId, prior.seasonId)).toEqual(prior)
    })

    const pick = { kind: 'pick' as const, pickId: 'pick-via-c', fromMemberId: 'member-b', toMemberId: 'member-a' }
    const mountRequest = async () => {
        mocks.params = { recipientMemberId: 'member-b', requestPickId: pick.pickId, rosterVisit: 'shortcut' }
        mocks.tradeItems = [mocks.tradeItems[0], pick]
        const visit = 'roster:shortcut'
        saveTradeComposerDraft(JSON.stringify({ ownerIdentity: 'user-a:league-a:member-a', seasonId: 'season-a', visit, mode: 'propose',
            sourceTradeId: null, selectedRecipientId: 'member-b', multiTeamMode: false, participantIds: ['member-a', 'member-b'],
            items: [pick], notes: '', expirationDays: '3', rosterPlan: { taxiPlayerIds: [], irPlayerIds: [], dropPlayerIds: [] } }))
        return mount()
    }

    it('restores the same visit without reselecting a removed pick, including after reload', async () => {
        const first = await mountRequest()
        expect(mocks.prefillFromItems).toHaveBeenCalledWith(['member-a', 'member-b'], [pick])
        mocks.tradeItems = [mocks.tradeItems[0]]
        await act(async () => { builder(first).props.onNotesChange('Keep the offer') })
        mocks.prefillFromItems.mockClear()
        const next = await reload(first)
        expect(mocks.prefillFromItems).toHaveBeenCalledWith(['member-a', 'member-b'], [mocks.tradeItems[0]])
        expect(builder(next).props.notes).toBe('Keep the offer')
        expect(mocks.selectAsset).not.toHaveBeenCalled()
        expect(mocks.write).not.toHaveBeenCalled()
        await act(async () => next.unmount())
    })

    it('does not move a roster request into a new season when reconnecting', async () => {
        const renderer = await mountRequest()
        await act(async () => { builder(renderer).props.onNotesChange('Only this season') })
        mocks.context.online = false
        await act(async () => renderer.rerender(React.createElement(ProposeTradeScreen)))
        mocks.getCurrentSeasonId.mockResolvedValue('season-b')
        mocks.context.online = true
        await act(async () => renderer.rerender(React.createElement(ProposeTradeScreen)))
        expect([...stored.values()]).toEqual([])
        expect(renderer.baseElement.textContent).toContain('Return to the roster')
        expect((findByTestId(renderer.baseElement, 'trade-submit') as HTMLButtonElement).disabled).toBe(true)
        await act(async () => renderer.unmount())
    })

    it.each(['Review', 'Send'])('blocks a moved pick at %s without dropping the rest of the terms', async step => {
        const renderer = await mountRequest()
        await act(async () => { builder(renderer).props.onNotesChange('Keep my notes') })
        if (step === 'Review') mocks.tradable.mockResolvedValue({ 'member-b': [] })
        await act(async () => await press(findByTestId(renderer.baseElement, 'trade-submit')))
        await wait()
        if (step === 'Send') {
            mocks.tradable.mockResolvedValue({ 'member-b': [] })
            await act(async () => await press(findByTestId(renderer.baseElement, 'trade-confirm-submit')))
        }
        expect(mocks.write).not.toHaveBeenCalled()
        expect((findByTestId(renderer.baseElement, 'trade-confirm-submit') as HTMLButtonElement).disabled).toBe(true)
        expect(renderer.baseElement.textContent).toContain('Unavailable')
        await act(async () => await press(findByLabel(renderer.baseElement, 'Close trade review')))
        expect(builder(renderer).props.notes).toBe('Keep my notes')
        await act(async () => renderer.unmount())
    })

    it('brings back the selected assets, notes and expiry for the same owner', async () => {
        const first = await mount()
        await act(async () => { builder(first).props.onNotesChange('Hold for the deadline') })
        await act(async () => { builder(first).props.onExpirationDaysChange('5') })
        expect(JSON.parse(stored.get(draftKey)!)).toMatchObject({ ownerIdentity: 'user-a:league-a:member-a', mode: 'propose',
            selectedRecipientId: 'member-b', items: mocks.tradeItems, notes: 'Hold for the deadline', expirationDays: '5' })

        const second = await reload(first)
        expect(mocks.prefillFromItems).toHaveBeenCalledWith(['member-a', 'member-b'], mocks.tradeItems)
        expect(builder(second).props.notes).toBe('Hold for the deadline')
        expect(builder(second).props.expirationDays).toBe('5')
        expect((findByTestId(second.baseElement, 'trade-submit') as HTMLButtonElement).disabled).toBe(false)
        await act(async () => { second.unmount() })
    })

    // Reported: a built trade vanished on opening a player. It must return, and must never replace an offer started elsewhere.
    it('brings a built trade back from a player, but never into another offer', async () => {
        const built = await mount()
        await act(async () => { builder(built).props.onNotesChange('Built before looking') })
        await act(async () => { built.unmount() })
        const returned = await mount()
        expect(mocks.prefillFromItems).toHaveBeenCalledWith(['member-a', 'member-b'], mocks.tradeItems)
        expect(builder(returned).props.notes).toBe('Built before looking')
        await act(async () => { returned.unmount() })

        mocks.prefillFromItems.mockClear()
        mocks.location = { key: 'other-visit', search: '?recipientMemberId=member-b' }
        const other = await mount()
        expect(mocks.prefillFromItems).not.toHaveBeenCalled()
        expect(builder(other).props.notes).toBe('')
        await act(async () => { other.unmount() })
    })

    it('drops a cancelled trade', async () => {
        const renderer = await mount()
        await act(async () => { await press(findByLabel(renderer.baseElement, 'Cancel trade proposal')) })
        expect(stored.has(draftKey)).toBe(true)
        await act(async () => { mocks.confirmAction.mock.calls[0][2]() })
        expect(mocks.back).toHaveBeenCalledTimes(1)
        await act(async () => { renderer.unmount() })
        expect(stored.has(draftKey)).toBe(false)
    })

    it('restores planned drops and incoming placements after a reload', async () => {
        mocks.context.currentLeague.allow_inactive_trades = true
        const first = await mount()
        await act(async () => await press(findByTestId(first.baseElement, 'trade-submit')))
        const plan = { taxiPlayerIds: [], irPlayerIds: ['player-b'], dropPlayerIds: ['drop'] }
        await act(async () => findAllMocks(first.baseElement, 'TradeRosterPlanEditor')[0].props.onChange(plan))
        const second = await reload(first)
        await act(async () => await press(findByTestId(second.baseElement, 'trade-submit')))
        expect(findAllMocks(second.baseElement, 'TradeRosterPlanEditor')[0].props.value).toEqual(plan)
        await act(async () => second.unmount())
    })

    it('never restores another owner\'s trade and drops it', async () => {
        const first = await mount()
        await act(async () => { builder(first).props.onNotesChange('Private note') })
        await act(async () => { first.unmount() })
        mocks.userId = 'user-b'
        const other = await mount()
        expect(mocks.prefillFromItems).not.toHaveBeenCalled()
        expect(builder(other).props.notes).toBe('')
        expect(JSON.parse(stored.get(draftKey)!).ownerIdentity).toBe('user-b:league-a:member-a')
        await act(async () => { other.unmount() })
    })

    it.each(['{bad', JSON.stringify({ ownerIdentity: 'user-a:league-a:member-a', mode: 'propose', sourceTradeId: null,
        multiTeamMode: false, selectedRecipientId: 'member-b', participantIds: ['member-a', 'member-b'],
        items: [{ kind: 'faab', fromMemberId: 'member-a', toMemberId: 'member-b', faabAmount: -5 }], notes: '', expirationDays: '3' })])(
        'ignores a damaged saved copy %#', async (saved) => {
            stored.set(draftKey, saved)
            const renderer = await mount()
            expect(mocks.prefillFromItems).not.toHaveBeenCalled()
            expect(JSON.parse(stored.get(draftKey)!).items).toEqual(mocks.tradeItems)
            await act(async () => { renderer.unmount() })
        })

    it('keeps a restored edit instead of reloading the saved trade over it', async () => {
        mocks.params = { editTradeId: 'trade-1' }
        mocks.getTradeById.mockResolvedValue({ id: 'trade-1', isMultiTeam: false })
        const first = await mount()
        await act(async () => { builder(first).props.onNotesChange('Edited terms') })
        mocks.prefillFromTrade.mockClear()
        const second = await reload(first)
        await act(async () => { await Promise.resolve() })
        expect(mocks.prefillFromTrade).not.toHaveBeenCalled()
        expect(builder(second).props.notes).toBe('Edited terms')
        await act(async () => { second.unmount() })
    })

    it('stops keeping a copy once Send starts and while the outcome is unknown', async () => {
        const submission = deferred<void>()
        mocks.write.mockReturnValueOnce(submission.promise).mockResolvedValue(undefined)
        const renderer = await mount()
        expect(stored.has(draftKey)).toBe(true)
        await act(async () => { await press(findByTestId(renderer.baseElement, 'trade-submit')) })
        await afterLegalityCheck()
        await act(async () => { fireEvent.click(findByTestId(renderer.baseElement, 'trade-confirm-submit')); await Promise.resolve() })
        expect(stored.has(draftKey)).toBe(false)
        // Let the send's error handling finish inside act, as one update.
        await act(async () => { submission.reject(new Error('Reply lost')); await new Promise(resolve => setTimeout(resolve, 0)) })
        expect(stored.has(draftKey)).toBe(false)
        await afterLegalityCheck()
        await act(async () => { await press(findByTestId(renderer.baseElement, 'trade-confirm-submit')) })
        expect(mocks.showSuccess).toHaveBeenCalledTimes(1)
        // A sent proposal leaves the screen, which keeps no copy behind.
        await act(async () => { renderer.unmount() })
        expect(stored.has(draftKey)).toBe(false)
    })

    it('recovers all three routes when the deadline passes during Send checks before any write', async () => {
        vi.useFakeTimers({ now: new Date('2027-02-11T20:59:59-08:00') })
        onTestFinished(() => { vi.useRealTimers() })
        Object.assign(mocks.context.currentLeague, { trade_deadline: '2027-02-11', timezone: 'America/Los_Angeles' })
        mocks.participantIds = ['member-a', 'member-b', 'member-c']
        mocks.tradeItems[1].toMemberId = 'member-c'
        mocks.tradeItems.push({ kind: 'player', fromMemberId: 'member-c', toMemberId: 'member-a', playerId: 'player-c' })
        const first = await mount()
        await act(async () => builder(first).props.onNotesChange('Three-way swap'))
        await act(async () => press(findByTestId(first.baseElement, 'trade-submit')))
        await afterLegalityCheck()
        const before = stored.get(draftKey)
        expect(JSON.parse(before!)).toMatchObject({ items: mocks.tradeItems, notes: 'Three-way swap', expirationDays: '3' })
        const check = deferred<unknown[]>()
        mocks.preview.mockReturnValueOnce(check.promise)
        await act(async () => { fireEvent.click(findByTestId(first.baseElement, 'trade-confirm-submit')) })
        await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
        await act(async () => check.resolve([{ memberId: 'member-a', legal: true }]))
        expect(mocks.write).not.toHaveBeenCalled()
        expect(stored.get(draftKey)).toBe(before)
        expect((findByTestId(first.baseElement, 'trade-confirm-submit') as HTMLButtonElement).disabled).toBe(true)
        const second = await reload(first)
        expect(mocks.prefillFromItems).toHaveBeenCalledWith(mocks.participantIds, mocks.tradeItems)
        expect(builder(second).props.notes).toBe('Three-way swap')
        expect(builder(second).props.expirationDays).toBe('3')
        await act(async () => second.unmount())
    })

    it('keeps an unsent draft if the season read fails instead of retrying a frozen request', async () => {
        const renderer = await mount()
        await act(async () => press(findByTestId(renderer.baseElement, 'trade-submit')))
        await afterLegalityCheck()
        const before = stored.get(draftKey)
        mocks.getCurrentSeasonId.mockRejectedValueOnce(new Error('Season unavailable'))
        await act(async () => press(findByTestId(renderer.baseElement, 'trade-confirm-submit')))
        expect(mocks.write).not.toHaveBeenCalled()
        expect(stored.get(draftKey)).toBe(before)
        await afterLegalityCheck()
        await act(async () => press(findByTestId(renderer.baseElement, 'trade-confirm-submit')))
        expect(mocks.write).toHaveBeenCalledOnce()
        expect(mocks.submitTradeComposer.mock.calls[1][0].requestId).not.toBe(mocks.submitTradeComposer.mock.calls[0][0].requestId)
        await act(async () => renderer.unmount())
    })

    // Regression: after a lost reply, a failed season check on reconnect gave the retry a new request ID. The server knows a
    // repeat only by that ID, so a three-team trade could be stored twice.
    const loseReplyThenFailSeasonCheck = async (form: string, mode: string) => {
        mocks.params = { recipientMemberId: 'member-b', ...(mode === 'propose' ? {} : { [`${mode}TradeId`]: 'trade-1' }) }
        if (mode !== 'propose') mocks.getTradeById.mockResolvedValue({ id: 'trade-1', isMultiTeam: form === 'three' })
        if (form === 'three') {
            mocks.participantIds = ['member-a', 'member-b', 'member-c']
            mocks.tradeItems[1].toMemberId = 'member-c'
            mocks.tradeItems.push({ kind: 'player', fromMemberId: 'member-c', toMemberId: 'member-a', playerId: 'player-c' })
        }
        const offers = new Set<string>()
        mocks.write.mockImplementation(async (...sent: unknown[]) => {
            offers.add((sent.at(-1) as { requestId: string }).requestId)
            if (mocks.write.mock.calls.length === 1) throw new Error('Reply lost')
        })
        const review = await openReview()
        const connect = async (online: boolean) => {
            mocks.context.online = online
            activity.active = online
            activity.epoch += 1
            await act(async () => review.screen.rerender(React.createElement(ProposeTradeScreen)))
        }
        const expectBlocked = async () => {
            expect(findAllByTestId(review.screen.baseElement, 'trade-confirm-submit')).toHaveLength(0)
            const open = findByTestId(review.screen.baseElement, 'trade-submit') as HTMLButtonElement
            expect(open.disabled).toBe(true)
            await act(async () => press(open))
            expect(mocks.write).toHaveBeenCalledOnce()
            expect([...stored.values()]).toEqual([])
        }
        const retrySeason = async () => act(async () => press(findByLabel(review.screen.baseElement, 'Could not verify the current season.')))
        await act(async () => press(review.send()))
        expect(offers.size).toBe(1)
        await connect(false)
        mocks.getCurrentSeasonId.mockRejectedValueOnce(new Error('Network request failed'))
        await connect(true)
        await expectBlocked()
        await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
        return { review, offers, expectBlocked, retrySeason }
    }

    it.each(['two', 'three'].flatMap(form => ['propose', 'edit', 'counter'].map(mode => [form, mode])))('repeats the same %s-team %s request once a failed season check recovers after a lost reply', async (form, mode) => {
        const { review, offers, expectBlocked, retrySeason } = await loseReplyThenFailSeasonCheck(form, mode)
        mocks.getCurrentSeasonId.mockResolvedValueOnce(null)
        await retrySeason()
        await expectBlocked()
        await retrySeason()
        await afterLegalityCheck()
        const unsentCopies = [...stored.values()]
        await act(async () => press(review.send()))
        const [first, second] = mocks.write.mock.calls
        expect(second).toEqual(first)
        expect(offers.size).toBe(1)
        expect(unsentCopies).toEqual([])
        expect(mocks.showSuccess).toHaveBeenCalledOnce()
        // A sent trade leaves the screen, which keeps no copy behind.
        await act(async () => review.screen.unmount())
        expect([...stored.values()]).toEqual([])
    })

    it('starts a new request when the recovered check verifies a new season', async () => {
        const { review, offers, retrySeason } = await loseReplyThenFailSeasonCheck('three', 'propose')
        mocks.getCurrentSeasonId.mockResolvedValue('season-b')
        await retrySeason()
        await afterLegalityCheck()
        await act(async () => press(review.send()))
        expect(mocks.write.mock.calls.map(call => call[2])).toEqual(['season-a', 'season-b'])
        expect(offers.size).toBe(2)
    })

    it('holds Review until the first season check answers, so no request is sent without a season to keep it under', async () => {
        const season = deferred<string>()
        mocks.getCurrentSeasonId.mockReturnValueOnce(season.promise)
        const renderer = await mount()
        const review = () => findByTestId(renderer.baseElement, 'trade-submit') as HTMLButtonElement
        expect(review().disabled).toBe(true)
        await act(async () => season.resolve('season-a'))
        expect(review().disabled).toBe(false)
        await act(async () => renderer.unmount())
    })

    it('keeps the copy again after a definite rejection', async () => {
        mocks.write.mockRejectedValueOnce(new RequestError('No active season found.', { code: 'P0001' }))
        const renderer = await mount()
        await act(async () => { await press(findByTestId(renderer.baseElement, 'trade-submit')) })
        await afterLegalityCheck()
        await act(async () => { await press(findByTestId(renderer.baseElement, 'trade-confirm-submit')) })
        expect(stored.has(draftKey)).toBe(true)
        await act(async () => { renderer.unmount() })
    })

    it('clears the copy when sign-out or an account switch clears session caches', async () => {
        const renderer = await mount()
        expect(stored.has(draftKey)).toBe(true)
        clearSessionCaches()
        expect(stored.has(draftKey)).toBe(false)
        await act(async () => { renderer.unmount() })
    })
})

const activity = vi.hoisted(() => ({ active: true, epoch: 0 }))
vi.mock('@/components/league/draft-room/useDraftActivity', () => { const gate = {
    canRead: () => activity.active, canAct: () => activity.active,
    capture: () => activity.epoch, isCurrent: (epoch: number) => activity.active && epoch === activity.epoch,
    markReady: () => {}, blockActions: () => {},
}; return { useDraftActivity: () => ({ ...gate, epoch: activity.epoch, ready: activity.active }) } })
beforeEach(() => { activity.active = true; activity.epoch = 0 })

it('defers trade member reads while inactive and reloads once on return', async () => {
    activity.active = false
    let view!: RenderResult
    await act(async () => { view = render(React.createElement(ProposeTradeScreen)) })
    expect(mocks.getLeagueMembers).not.toHaveBeenCalled()
    activity.active = true; activity.epoch += 1
    await act(async () => view.rerender(React.createElement(ProposeTradeScreen)))
    expect(mocks.getLeagueMembers).toHaveBeenCalledTimes(1)
    await act(async () => view.unmount())
})

it('does not send a trade after membership is removed before confirmation', async () => {
    let view!: RenderResult
    await act(async () => { view = render(React.createElement(ProposeTradeScreen)) })
    await act(async () => await press(findByTestId(view.baseElement, 'trade-submit')))
    mocks.getLeagueMembers.mockResolvedValue([])
    await afterLegalityCheck()
    await act(async () => await press(findByTestId(view.baseElement, 'trade-confirm-submit')))
    expect(mocks.submitTradeComposer).not.toHaveBeenCalled()
    await act(async () => view.unmount())
})
it('does not read or send from a confirmation retained while the route is inactive', async () => {
    let view!: RenderResult
    await act(async () => { view = render(React.createElement(ProposeTradeScreen)) })
    await act(async () => await press(findByTestId(view.baseElement, 'trade-submit')))
    // The handler a retained confirmation still holds once the route goes inactive.
    const confirm = reactPropsOf(findByTestId(view.baseElement, 'trade-confirm-submit')).onClick
    mocks.getLeagueMembers.mockClear()
    activity.active = false; activity.epoch += 1
    await act(async () => confirm())
    expect(mocks.getLeagueMembers).not.toHaveBeenCalled()
    expect(mocks.submitTradeComposer).not.toHaveBeenCalled()
    await act(async () => view.unmount())
})

it.each([
    ['background', 'sent'], ['closed', 'sent'], ['closed', 'refused'], ['closed', 'unanswered'], ['closed', 'over a limit'], ['closed', 'no longer a member'],
])('finishes a confirmed Send once after the form is left for %s: %s', async (left, outcome) => {
    let view!: RenderResult
    await act(async () => { view = render(React.createElement(ProposeTradeScreen)) })
    await act(async () => await press(findByTestId(view.baseElement, 'trade-submit')))
    await afterLegalityCheck()
    const members = deferred<unknown[]>()
    mocks.getLeagueMembers.mockReturnValueOnce(members.promise)
    if (outcome === 'refused') mocks.write.mockRejectedValueOnce(new RequestError('Server refused', { code: 'PA005' }))
    if (outcome === 'unanswered') mocks.write.mockRejectedValueOnce(new Error('Connection lost'))
    if (outcome === 'over a limit') mocks.preview.mockResolvedValue([{ memberId: 'member-a', legal: false, reasons: [], error: null }])
    await act(async () => { void press(findByTestId(view.baseElement, 'trade-confirm-submit')) })
    activity.active = false; activity.epoch += 1
    await act(async () => left === 'closed' ? view.unmount() : view.rerender(React.createElement(ProposeTradeScreen)))
    await act(async () => { members.resolve(outcome === 'no longer a member' ? [] : [{ id: 'member-a', user_id: 'user-a' }]); await wait() })
    expect(mocks.write).toHaveBeenCalledTimes(['sent', 'refused', 'unanswered'].includes(outcome) ? 1 : 0)
    const told = { sent: [], refused: [['Could not send the trade', 'Server refused']],
        unanswered: [['Check your offers', 'The trade may already have been sent. Check your offers before you send it again.']],
        'over a limit': [['Could not send the trade', 'It would leave your roster over a limit. Check the offer and try again.']],
        'no longer a member': [['Could not send the trade', 'You no longer belong to this league.']] }[outcome]
    expect(mocks.showAlert.mock.calls).toEqual(told)
})

it('clears the former actor notes when the mounted composer changes owners', async () => {
    let view!: RenderResult
    await act(async () => { view = render(React.createElement(ProposeTradeScreen)) })
    const builder = () => findMock(view.baseElement, 'MultiTeamTradeBuilder')
    await act(async () => builder().props.onNotesChange('Former actor private note'))
    mocks.userId = 'user-b'
    await act(async () => view.rerender(React.createElement(ProposeTradeScreen)))
    expect(builder().props.notes).toBe('')
    await act(async () => view.unmount())
})

const openReview = async () => {
    vi.useFakeTimers({ now: new Date('2026-12-17T23:59:58-05:00') })
    onTestFinished(() => { vi.useRealTimers() })
    let screen!: RenderResult
    await act(async () => { screen = render(React.createElement(ProposeTradeScreen)); await Promise.resolve() })
    onTestFinished(async () => { await act(async () => screen.unmount()) })
    await act(async () => { await press(findByTestId(screen.baseElement, 'trade-submit')) })
    await afterLegalityCheck()
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    return {
        screen,
        status: () => textHosts(findByTestId(screen.baseElement, 'trade-roster-status'))
            .map(node => React.Children.toArray(node.textContent).join('')),
        send: () => findByTestId(screen.baseElement, 'trade-confirm-submit'),
    }
}

it('explains why Send is disabled offline and restores the same proposal on reconnect', async () => {
    const review = await openReview()
    const items = () => findMock(review.screen.baseElement, 'TradeCard').props.trade.routedItems
    const original = items()
    expect(original).toHaveLength(2)
    expect(review.status()).toEqual(['Valid roster'])
    mocks.context.online = false
    await act(async () => review.screen.rerender(React.createElement(ProposeTradeScreen)))
    expect(review.status()).toEqual(['You’re offline. Reconnect to send.'])
    expect((review.send() as HTMLButtonElement).disabled).toBe(true)
    await act(async () => { await press(review.send()) })
    expect(mocks.submitTradeComposer).not.toHaveBeenCalled()
    expect(items()).toEqual(original)

    mocks.context.online = true
    await act(async () => review.screen.rerender(React.createElement(ProposeTradeScreen)))
    expect(review.status()).toEqual(['Valid roster'])
    expect((review.send() as HTMLButtonElement).disabled).toBe(false)
    expect(items()).toEqual(original)
    expect(mocks.submitTradeComposer).not.toHaveBeenCalled()
})

it.each(['America/New_York', 'America/Los_Angeles', 'Europe/London'])('locks Send at Eastern midnight without leaving Review in %s', async timezone => {
    Object.assign(mocks.context.currentLeague, { trade_deadline: '2026-12-17', timezone })
    const review = await openReview()
    expect(review.status()).toEqual(['Valid roster'])
    expect((review.send() as HTMLButtonElement).disabled).toBe(false)
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(review.status()).toEqual(['Trading is closed in this league.'])
    expect((review.send() as HTMLButtonElement).disabled).toBe(true)
    await act(async () => { await press(review.send()) })
    expect(mocks.submitTradeComposer).not.toHaveBeenCalled()
})

it('reopens Review after the current final and sends a three-day offer without the old cap', async () => {
    Object.assign(mocks.context.currentLeague, { status: 'playoffs', trade_deadline: '2026-12-17', timezone: 'America/New_York' })
    mocks.participantIds = ['member-a', 'member-b', 'member-c']
    mocks.tradeItems[1].toMemberId = 'member-c'
    mocks.tradeItems.push({ kind: 'player', fromMemberId: 'member-c', toMemberId: 'member-a', playerId: 'player-c' })
    const review = await openReview()
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(review.status()).toEqual(['Trading is closed in this league.'])
    mocks.hasCurrentChampion.mockResolvedValue(true)
    await act(async () => {
        window.dispatchEvent(new Event('focus'))
        await vi.advanceTimersByTimeAsync(250)
    })
    expect(review.status()).toEqual(['Valid roster'])
    const expiresAt = new Date(Date.now() + 3 * 86_400_000).toISOString()
    expect(findMock(review.screen.baseElement, 'TradeCard').props.trade.expiresAt).toBe(expiresAt)
    await act(async () => press(review.send()))
    expect(mocks.write).toHaveBeenCalledWith('member-a', 'league-a', 'season-a', expect.objectContaining({ expiresAt }))
})

it('holds a lost-reply retry offline but lets it reuse the request after trading closes', async () => {
    const review = await openReview()
    mocks.write.mockRejectedValueOnce(new Error('Lost reply'))
    await act(async () => { await press(review.send()) })
    const first = mocks.submitTradeComposer.mock.calls[0][0]
    mocks.context.online = false
    mocks.context.currentLeague.trade_deadline = '2026-12-16'
    await act(async () => review.screen.rerender(React.createElement(ProposeTradeScreen)))
    expect(review.status()).toEqual(['You’re offline. Reconnect to send.'])
    expect((review.send() as HTMLButtonElement).disabled).toBe(true)
    await act(async () => { await press(review.send()) })
    expect(mocks.submitTradeComposer).toHaveBeenCalledTimes(1)

    mocks.context.online = true
    await act(async () => review.screen.rerender(React.createElement(ProposeTradeScreen)))
    expect(review.status()).toEqual(['Valid roster'])
    expect((review.send() as HTMLButtonElement).disabled).toBe(false)
    await act(async () => { await press(review.send()) })
    expect(mocks.submitTradeComposer.mock.calls[1][0]).toEqual(first)
})

it('names an unavailable selection on the open Review instead of checking the roster', async () => {
    const review = await openReview()
    expect(review.status()).toEqual(['Valid roster'])
    expect((review.send() as HTMLButtonElement).disabled).toBe(false)

    mocks.selectedAssetsAvailable = false
    await act(async () => review.screen.rerender(React.createElement(ProposeTradeScreen)))
    expect(review.status()).toEqual(['Unavailable players or picks', '• Close this review and remove them before you send.'])
    expect((review.send() as HTMLButtonElement).disabled).toBe(true)
    await act(async () => { await press(review.send()) })
    expect(mocks.submitTradeComposer).not.toHaveBeenCalled()
})

it('says on the open Review that the person no longer belongs to the league, and checks again on Retry', async () => {
    const review = await openReview()
    mocks.getLeagueMembers.mockResolvedValueOnce([])
    await act(async () => { await press(review.send()) })
    const banner = findByLabel(review.screen.baseElement, 'You no longer belong to this league.')
    expect(mocks.write).not.toHaveBeenCalled()
    await act(async () => { await press(banner) })
    await wait()
    expect(review.screen.queryByLabelText('You no longer belong to this league.')).toBeNull()
    expect((review.send() as HTMLButtonElement).disabled).toBe(false)
})

it('offers the trade assets retry on the open Review when a pick read fails', async () => {
    const review = await openReview()
    mocks.rosterError = 'Network request failed'
    mocks.assetsReady = false
    mocks.selectedAssetsAvailable = false
    await act(async () => review.screen.rerender(React.createElement(ProposeTradeScreen)))
    const banner = findByLabel(review.screen.baseElement, 'Network request failed')
    expect((review.send() as HTMLButtonElement).disabled).toBe(true)
    await act(async () => { await press(banner) })
    expect(mocks.retryComposer).toHaveBeenCalledTimes(1)
})

it('reveals the editor only after selected participant assets settle', async () => {
    let screen!: RenderResult
    mocks.assetsLoaded = false
    mocks.params = { recipientMemberId: 'member-b' }
    await act(async () => { screen = render(React.createElement(ProposeTradeScreen)) })
    expect(findAllMocks(screen.baseElement, 'MultiTeamTradeBuilder')).toHaveLength(0)
    expect(screen.baseElement.textContent).not.toContain('Pick a team to trade with')
    mocks.assetsLoaded = true
    await act(async () => screen.rerender(React.createElement(ProposeTradeScreen)))
    expect(findAllMocks(screen.baseElement, 'MultiTeamTradeBuilder')).toHaveLength(1)
    await act(async () => screen.unmount())
})

it.each(['editTradeId', 'counterTradeId'])('locks the original two-team counterparty for %s', async (sourceParam) => {
    mocks.params = { [sourceParam]: 'source' }
    mocks.getTradeById.mockResolvedValue({ id: 'source', isMultiTeam: false })
    mocks.getLeagueMembers.mockResolvedValue([
        { id: 'member-a', user_id: 'user-a', team_name: 'Team A' },
        { id: 'member-b', team_name: 'Team B' },
        { id: 'member-c', team_name: 'Team C' },
    ])
    let renderer!: RenderResult
    await act(async () => { renderer = render(React.createElement(ProposeTradeScreen)); await Promise.resolve() })
    expect(findAllByTestId(renderer.baseElement, 'trade-participant-member-c')).toHaveLength(0)
    expect(findAllByTestId(renderer.baseElement, 'trade-add-team')).toHaveLength(0)
    expect(findAllByTestId(renderer.baseElement, 'trade-remove-participant-member-b')).toHaveLength(0)
    const originalTeam = findByTestId(renderer.baseElement, 'trade-participant-member-b')
    expect(a11yState(originalTeam).selected).toBe(true)
    await act(async () => { renderer.unmount() })
})

it.each(['two', 'multi'])('prunes removed placements and offered drops before the %s-team send', async form => {
    mocks.context.currentLeague.allow_inactive_trades = true
    if (form === 'multi') {
        mocks.participantIds = ['member-a', 'member-b', 'member-c']
        mocks.tradeItems.push({ kind: 'player', fromMemberId: 'member-c', toMemberId: 'member-a', playerId: 'player-c' })
    }
    mocks.tradeItems.push(
        { kind: 'player', fromMemberId: 'member-b', toMemberId: 'member-a', playerId: 'incoming-taxi' },
        { kind: 'player', fromMemberId: 'member-b', toMemberId: 'member-a', playerId: 'incoming-ir' },
    )
    let screen!: RenderResult
    await act(async () => { screen = render(React.createElement(ProposeTradeScreen)) })
    await act(async () => await press(findByTestId(screen.baseElement, 'trade-submit')))
    const editor = () => findAllMocks(screen.baseElement, 'TradeRosterPlanEditor')[0]
    await act(async () => editor().props.onChange({ taxiPlayerIds: ['incoming-taxi'], irPlayerIds: ['incoming-ir', 'player-b'], dropPlayerIds: ['drop', 'keep-drop', 'not-mine'] }))
    mocks.tradeItems = mocks.tradeItems.filter(item => item.kind !== 'player' || !['incoming-taxi', 'incoming-ir'].includes(item.playerId))
    mocks.tradeItems.push({ kind: 'player', fromMemberId: 'member-a', toMemberId: 'member-b', playerId: 'drop' })
    await act(async () => screen.rerender(React.createElement(ProposeTradeScreen)))
    const expected = { taxiPlayerIds: [], irPlayerIds: ['player-b'], dropPlayerIds: ['keep-drop'] }
    expect(editor().props.value).toEqual(expected)
    await afterLegalityCheck()
    await act(async () => await press(findByTestId(screen.baseElement, 'trade-confirm-submit')))
    const send = form === 'multi' ? mocks.submitMultiTeamTradeComposer : mocks.submitTradeComposer
    expect(send).toHaveBeenCalledOnce()
    const input = send.mock.calls[0][0]
    expect(form === 'multi' ? input.rosterPlan : input.payload.rosterPlan).toEqual(expected)
    await act(async () => screen.unmount())
})

it.each(['edit', 'counter'])('prefills and submits the actor roster plan in %s mode', async mode => {
    mocks.params = { [mode === 'edit' ? 'editTradeId' : 'counterTradeId']: 'source' }
    mocks.context.currentLeague.allow_inactive_trades = true
    mocks.tradeItems.push(
        { kind: 'player', fromMemberId: 'member-b', toMemberId: 'member-a', playerId: 'incoming-taxi' },
        { kind: 'player', fromMemberId: 'member-b', toMemberId: 'member-a', playerId: 'incoming-ir' },
    )
    mocks.getTradeById.mockResolvedValue({
        isMultiTeam: false,
        routedItems: [
            { kind: 'player', playerId: 'incoming-taxi', toMemberId: 'member-a', toTaxi: true },
            { kind: 'player', playerId: 'incoming-ir', toMemberId: 'member-a', toIR: true },
            { kind: 'player', playerId: 'player-a', toMemberId: 'member-b', toTaxi: true },
        ],
        participants: [
            { memberId: 'member-a', dropPlayerIds: ['keep-drop', 'player-a', 'gone'] },
            { memberId: 'member-b', dropPlayerIds: ['other-drop'] },
        ],
    })
    let renderer!: RenderResult
    try {
        await act(async () => { renderer = render(React.createElement(ProposeTradeScreen)) })
        const expected = { taxiPlayerIds: ['incoming-taxi'], irPlayerIds: ['incoming-ir'], dropPlayerIds: ['keep-drop'], rosterMoves: [] }
        await act(async () => await press(findByTestId(renderer.baseElement, 'trade-submit')))
        expect(findAllMocks(renderer.baseElement, 'TradeRosterPlanEditor')[0].props.value).toEqual(expected)
        await afterLegalityCheck()
        await act(async () => await press(findByTestId(renderer.baseElement, 'trade-confirm-submit')))
        expect(mocks.submitTradeComposer.mock.calls[0][0].payload.rosterPlan).toEqual(expected)
    } finally { await act(async () => renderer?.unmount()) }
})

it('keeps the draft when SQL reports an ineligible taxi player', async () => {
    const reason = { rule: 'taxi_eligibility', message: 'Team A must move Player A from taxi.', suggestedMoves: [] }
    mocks.preview.mockResolvedValue([{ memberId: 'member-a', legal: false, roster: [], reasons: [reason], error: reason.message }])
    let renderer!: RenderResult
    await act(async () => { renderer = render(React.createElement(ProposeTradeScreen)) })
    await act(async () => await press(findByTestId(renderer.baseElement, 'trade-submit')))
    await afterLegalityCheck()
    await act(async () => await press(findByTestId(renderer.baseElement, 'trade-confirm-submit')))
    expect(mocks.submitTradeComposer).not.toHaveBeenCalled()
    expect(findMock(renderer.baseElement, 'TradeRosterPlanEditor').props.preview.reasons).toEqual([reason])
    await act(async () => renderer.unmount())
})

it('waits for SQL to approve the viewer roster and preserves selected drops', async () => {
    mocks.preview.mockResolvedValue([{ memberId: 'member-b', legal: false, error: 'Team B is full.', reasons: [] }])
    let screen!: RenderResult
    await act(async () => { screen = render(React.createElement(ProposeTradeScreen)) })
    await act(async () => await press(findByTestId(screen.baseElement, 'trade-submit')))
    const send = () => findByTestId(screen.baseElement, 'trade-confirm-submit')
    await afterLegalityCheck()
    // While SQL has not approved the viewer's roster, Send does nothing.
    await act(async () => await press(send()))
    expect(mocks.submitTradeComposer).not.toHaveBeenCalled()
    // Choosing a drop rechecks the roster; once SQL approves it, the same drop is sent.
    mocks.preview.mockResolvedValue([{ memberId: 'member-a', legal: true, error: null, reasons: [] }])
    await act(async () => findAllMocks(screen.baseElement, 'TradeRosterPlanEditor')[0].props.onChange({ taxiPlayerIds: [], irPlayerIds: [], dropPlayerIds: ['drop'] }))
    await afterLegalityCheck()
    expect(findAllMocks(screen.baseElement, 'TradeRosterPlanEditor')[0].props.value.dropPlayerIds).toEqual(['drop'])
    await act(async () => await press(send()))
    expect(mocks.submitTradeComposer.mock.calls[0][0].payload.rosterPlan.dropPlayerIds).toEqual(['drop'])
    await act(async () => screen.unmount())
})

it('shows only the viewer roster and permits sending when the other team needs room', async () => {
    mocks.preview.mockResolvedValue([
        { memberId: 'member-a', teamName: 'Team A', legal: true, error: null, reasons: [] },
        { memberId: 'member-b', teamName: 'Team B', legal: false, error: 'Full', reasons: [{ rule: 'active_slots' }] },
    ])
    let screen!: RenderResult
    await act(async () => { screen = render(React.createElement(ProposeTradeScreen)) })
    await act(async () => await press(findByTestId(screen.baseElement, 'trade-submit')))
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 220)) })
    expect(findAllMocks(screen.baseElement, 'TradeRosterPlanEditor')).toHaveLength(1)
    expect(screen.baseElement.textContent).not.toContain('will need to make room to accept')
    expect((findByTestId(screen.baseElement, 'trade-confirm-submit') as HTMLButtonElement).disabled).toBe(false)
    await afterLegalityCheck()
    await act(async () => await press(findByTestId(screen.baseElement, 'trade-confirm-submit')))
    expect(mocks.submitTradeComposer).toHaveBeenCalledTimes(1)
    await act(async () => screen.unmount())
})

// The estimate request pauses offline even when the proposal still has both players selected.
it.each(['builder', 'review'])('shows the estimate as unavailable rather than updating while the %s is offline', async step => {
    let screen!: RenderResult
    await act(async () => { screen = render(React.createElement(ProposeTradeScreen)) })
    const value = () => textHosts(findByTestId(screen.baseElement, 'trade-value')).map(node => node.textContent).join(' ')
    const setOnline = async (online: boolean) => {
        mocks.context.online = online
        activity.active = online
        activity.epoch += 1
        await act(async () => screen.rerender(React.createElement(ProposeTradeScreen)))
    }
    try {
        if (step === 'review') await act(async () => await press(findByTestId(screen.baseElement, 'trade-submit')))
        await setOnline(false)
        expect(value()).toMatch(/unavailable offline/i)
        expect(value()).not.toMatch(/updating|retry/i)
        await setOnline(true)
        expect(value()).not.toMatch(/offline/i)
    } finally { await act(async () => screen.unmount()) }
})

it('reopens the saved trade editor offline without fetching members or enabling Send', async () => {
    mocks.params = {}
    let screen!: RenderResult
    await act(async () => { screen = render(React.createElement(ProposeTradeScreen)) })
    expect(findByTestId(screen.baseElement, 'trade-participant-member-b')).toBeTruthy()
    await act(async () => screen.unmount())
    mocks.getLeagueMembers.mockClear()
    mocks.getCurrentSeasonId.mockClear()
    mocks.context.online = false
    activity.active = false
    activity.epoch += 1
    await act(async () => { screen = render(React.createElement(ProposeTradeScreen)) })
    try {
        expect(findByTestId(screen.baseElement, 'trade-participant-member-b')).toBeTruthy()
        expect((findByTestId(screen.baseElement, 'trade-submit') as HTMLButtonElement).disabled).toBe(true)
        expect(mocks.getLeagueMembers).not.toHaveBeenCalled()
        expect(mocks.getCurrentSeasonId).not.toHaveBeenCalled()
    } finally { await act(async () => screen.unmount()) }
    mocks.userId = 'another-user'
    await act(async () => { screen = render(React.createElement(ProposeTradeScreen)) })
    try { expect(findAllByTestId(screen.baseElement, 'trade-participant-member-b')).toHaveLength(0) }
    finally { await act(async () => screen.unmount()) }
})

describe('trade partners', () => {
    beforeEach(() => {
        mocks.getLeagueMembers.mockResolvedValue([
            { id: 'member-a', user_id: 'user-a', team_name: 'Team A' },
            { id: 'member-b', team_name: 'Team B' },
            { id: 'member-c', team_name: 'Team C' },
        ])
    })

    it('turns a two-team trade into a three-team trade when a team is added', async () => {
        let renderer!: RenderResult
        await act(async () => { renderer = render(React.createElement(ProposeTradeScreen)); await Promise.resolve() })
        expect(a11yState(findAllByTestId(renderer.baseElement, 'trade-participant-member-b')[0]).selected).toBe(true)
        mocks.setParticipantIds.mockClear()
        await act(async () => { await press(findByTestId(renderer.baseElement, 'trade-participant-member-c')) })
        expect(mocks.setParticipantIds).toHaveBeenLastCalledWith(['member-a', 'member-b', 'member-c'])
        await act(async () => { renderer.unmount() })
    })

    it('returns to a two-team trade when a multi-team partner is removed', async () => {
        mocks.params = {}
        mocks.participantIds = ['member-a', 'member-b', 'member-c']
        let renderer!: RenderResult
        await act(async () => { renderer = render(React.createElement(ProposeTradeScreen)); await Promise.resolve() })
        mocks.setParticipantIds.mockClear()
        await act(async () => { await press(findByTestId(renderer.baseElement, 'trade-remove-participant-member-c')) })
        expect(mocks.setParticipantIds).toHaveBeenLastCalledWith(['member-a', 'member-b'])
        await act(async () => { renderer.unmount() })
    })
})

// Last, since signing out again clears what the tests before it share.
it('closes the form when its offer waits in the queue', async () => {
    const waitInQueue = signInWithQueue('user-a')
    const review = await openReview()
    mocks.write.mockImplementationOnce(waitInQueue)
    await act(async () => { await press(review.send()) })
    expect(mocks.back).toHaveBeenCalledOnce()
    expect(mocks.showAlert).not.toHaveBeenCalled()
})
