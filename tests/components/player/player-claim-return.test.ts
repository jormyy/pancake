// @vitest-environment happy-dom
import React from 'react'
import { act, render, type RenderResult } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import PlayerDetailScreen from '@/components/screens/player/[id]'
import { headerPlayer, memberTransactionState } from '@/tests/helpers/fixtures'
import { findByLabel, press } from '@/tests/helpers/dom-tree'
import { clearScreenViews, saveScreenView } from '@/lib/cache/screen-cache'
import { applyLeagueVersion } from '@/lib/league-version'
import { screenScope } from '@/lib/cache/screen-scope'
import { currentSeasonYear } from '@/lib/shared/season'
import { clearSessionCaches, setSessionOwner } from '@/lib/session-cache-registry'
import { cancelWaiverClaim, editWaiverBid, editWaiverClaim, submitWaiverClaim } from '@/lib/waivers'
import { notifyMemberClaimsChanged } from '@/lib/claim-updates'
import type { Confirmed } from '@/lib/confirmed-action'
import type { PlayerView } from '@/lib/cache/view-types'

const env = vi.hoisted(() => ({
    params: { id: 'player-52' },
    leagueId: 'league-1',
    memberId: 'member-1',
    userId: 'user-1',
    online: true,
    membershipValidated: true,
    push: vi.fn(),
    dismissTo: vi.fn(),
    apiPost: vi.fn(),
    fetchView: vi.fn(),
    fetchVersion: vi.fn(),
}))

vi.mock('@/lib/navigation', () => ({
    Stack: { Screen: () => null },
    useLocalSearchParams: () => env.params,
    useRouter: () => ({ push: env.push, dismissTo: env.dismissTo }),
    useIsFocused: () => true,
}))
vi.mock('@/contexts/league-context', () => ({
    useLeagueContext: () => ({
        current: { id: env.memberId, team_name: 'Team 1' },
        currentLeague: { id: env.leagueId, scoring_settings: { points: 1 }, roster_size: 15, ir_slots: 1, taxi_slots: 2 },
        membershipValidated: env.membershipValidated,
    }),
}))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: env.userId }, loading: false }) }))
vi.mock('@/hooks/use-online-status', () => ({ useOnlineStatus: () => env.online }))
vi.mock('@/hooks/use-browser-read-activity', () => ({ useBrowserReadActivity: () => ({ active: true, revision: 1 }) }))
vi.mock('@/hooks/use-saved-players', () => ({
    useSavedPlayers: () => ({
        savedIds: new Set<string>(),
        confirmedIds: new Set<string>(),
        savedIdList: [],
        pendingIds: new Set<string>(),
        loading: false,
        verified: true,
        error: null,
        toggleSave: vi.fn(),
        refresh: vi.fn(),
    }),
}))
vi.mock('@/hooks/use-quick-add', () => ({
    useQuickAdd: () => ({
        adding: null,
        addBlockedReason: null,
        handleAdd: vi.fn(),
        handleClaim: vi.fn(),
        dropPickerPlayer: null,
        irModal: null,
        irMoveCandidates: [],
    }),
}))
vi.mock('@/lib/shared/api', () => ({ apiPost: env.apiPost }))
vi.mock('@/lib/supabase', () => ({
    readStoredAuthState: () => ({
        status: 'valid',
        session: { access_token: 'tok', expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: env.userId } },
    }),
    supabase: {
        auth: {
            getSession: async () => ({
                data: { session: { access_token: 'tok', user: { id: env.userId } } },
            }),
        },
    },
}))
vi.mock('@/lib/roster', () => ({ dropPlayer: vi.fn() }))
vi.mock('@/lib/alert', () => ({ showAlert: vi.fn(), confirmAction: vi.fn() }))
vi.mock('@/components/ui', async () => {
    const { mockHost } = await import('@/tests/helpers/mock-host')
    return {
        Page: mockHost('Page'),
        FilterSelect: mockHost('FilterSelect'),
        BackButton: mockHost('BackButton'),
        usePageMetrics: () => ({ padX: 16, usableWidth: 1366, compact: false }),
    }
})
vi.mock('@/components/ui/useGoBack', () => ({ useGoBack: () => vi.fn() }))
vi.mock('@/components/ui/Sheet', async () => {
    const { mockHost } = await import('@/tests/helpers/mock-host')
    return { Sheet: mockHost('Sheet') }
})
vi.mock('@/components/IRResolutionModal', () => ({ IRResolutionModal: () => null }))
vi.mock('@/components/DropPlayerPickerModal', () => ({ DropPlayerPickerModal: () => null }))
vi.mock('@/components/ScreenErrorFallback', () => ({ ScreenErrorFallback: () => null }))
vi.mock('@/components/Avatar', async () => {
    const { mockHost } = await import('@/tests/helpers/mock-host')
    return { Avatar: mockHost('Avatar') }
})
vi.mock('@/components/PosTag', async () => {
    const { mockHost } = await import('@/tests/helpers/mock-host')
    return { PosTag: mockHost('PosTag') }
})
vi.mock('@/lib/format', () => ({ playerHeadshotUrl: () => null }))
vi.mock('@/lib/players', () => ({ getEligiblePositions: () => ['SF'], getPlayerTransactionHistory: vi.fn() }))
const stableCanRead = () => env.membershipValidated
const stableIsCurrentRead = () => env.membershipValidated

vi.mock('@/hooks/use-player-screen-data', async importOriginal => {
    const actual = await importOriginal<typeof import('@/hooks/use-player-screen-data')>()
    return {
        usePlayerScreenData: (playerId: string, leagueId: string | null, options?: { ownerKey?: string; authorized?: boolean; scoringSettings?: unknown }) => {
            // Read the real screen-cache overview without scheduling timers or games reads.
            void actual
            void options
            const scope = env.userId && env.memberId && leagueId
                ? screenScope('player', leagueId, env.memberId, { playerId, seasonYear: currentSeasonYear(), section: 'overview' }, env.userId)
                : null
            return {
                canRead: stableCanRead,
                readEpoch: `${env.userId}:${env.leagueId}:${env.memberId}:${playerId}`,
                isCurrentRead: stableIsCurrentRead,
                rosterRevision: 1,
                initialSettled: true,
                player: { ...headerPlayer({ display_name: 'Player 52' }), id: playerId },
                loading: false,
                playerError: null,
                availableSeasons: [currentSeasonYear()],
                selectedSeason: currentSeasonYear(),
                handleSeasonSelect: vi.fn(),
                retrySeason: vi.fn(),
                seasonAverages: null,
                seasonLoading: false,
                seasonError: null,
                gameLogLoading: false,
                gameLogError: null,
                includesLive: false,
                liveGame: null,
                gameLog: [],
                hasMoreGames: false,
                loadMoreGames: vi.fn(),
                fantasyPointsMap: new Map(),
                avgFantasyPoints: 0,
                nextProjection: null,
                projectionError: null,
                projectionSettled: true,
                transactions: [],
                transactionsError: null,
                transactionsSettled: true,
                view: scope ? cachedOverviewRef.get() : undefined,
                opened: {},
                toggleSection: vi.fn(),
                news: [],
                newsLoading: false,
                newsError: null,
                historyLoading: false,
                retryGames: vi.fn(),
                retryNews: vi.fn(),
                retryHistory: vi.fn(),
            }
        },
    }
})
vi.mock('@/hooks/use-screen-view', () => ({ useScreenView: () => ({ data: { roster: [] } }) }))

const cachedOverviewRef = {
    get: (): PlayerView | undefined => undefined,
}

function makePlayerView(claimPending: boolean, version = '10'): PlayerView {
    return {
        context: {
            leagueId: env.leagueId,
            memberId: env.memberId,
            seasonId: 'season-1',
            seasonYear: currentSeasonYear(),
            weekNumber: 1,
            today: '2026-12-31',
            version,
            stale: false,
        },
        player: { ...headerPlayer({ display_name: 'Player 52' }), id: env.params.id } as PlayerView['player'],
        availableSeasons: [currentSeasonYear()],
        averages: null,
        avgFantasyPoints: 0,
        nextProjection: null,
        scoringSettings: { points: 1 },
        pickup: {
            status: { status: 'free_agent' },
            transactionState: memberTransactionState(),
            claimPending,
            roster: [],
        },
    } as unknown as PlayerView
}

function overviewScope(leagueId = env.leagueId, memberId = env.memberId, playerId = env.params.id, accountId = env.userId) {
    return screenScope('player', leagueId, memberId, { playerId, seasonYear: currentSeasonYear(), section: 'overview' }, accountId)
}

let mounted: RenderResult | undefined

beforeEach(async () => {
    vi.clearAllMocks()
    env.apiPost.mockReset()
    env.fetchView.mockReset()
    env.fetchVersion.mockReset()
    env.params = { id: 'player-52' }
    env.leagueId = 'league-1'
    env.memberId = 'member-1'
    env.userId = 'user-1'
    env.online = true
    env.membershipValidated = true
    env.apiPost.mockResolvedValue({ ok: true })
    setSessionOwner(null)
    setSessionOwner('user-1')
    clearScreenViews()
    const { cachedScreenView } = await import('@/lib/cache/screen-cache')
    cachedOverviewRef.get = () => cachedScreenView<PlayerView>(overviewScope())?.value
    env.fetchVersion.mockResolvedValue({ version: '10', changes: [] })
    env.fetchView.mockResolvedValue(makePlayerView(false, '10'))
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        if (url.includes('/version?')) {
            const body = await env.fetchVersion(url)
            return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
        }
        const body = await env.fetchView(url)
        return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }))
})

afterEach(async () => {
    await act(async () => { mounted?.unmount() })
    mounted = undefined
    clearSessionCaches()
    vi.unstubAllGlobals()
})

describe('PlayerDetailScreen claim confirmation continuity (PANC-636)', () => {
    it('never shows usable Claim on return after submitWaiverClaim confirms, even while the cached overview is still clean', async () => {
        // Seed the exact PANC-629 / PANC-597 race state: clean cached pre-claim view before /version or Realtime arrives.
        saveScreenView(overviewScope(), makePlayerView(false, '10'), '10')
        const serverRefresh = Promise.withResolvers<PlayerView>()
        env.fetchView.mockReturnValueOnce(serverRefresh.promise)

        await submitWaiverClaim('member-1', 'league-1', 'player-52', undefined, { bidAmount: 7 })

        // Return to PlayerDetailScreen while /version and Realtime have NOT invalidated the cache yet.
        await act(async () => { mounted = render(React.createElement(PlayerDetailScreen)) })

        // Old Claim button must NEVER appear; View claim must be shown immediately from the confirmed claim.
        expect(mounted!.queryByLabelText('Claim Player 52')).toBeNull()
        const viewBtn = findByLabel(mounted!.baseElement, 'View claim Player 52') as HTMLButtonElement
        expect(viewBtn.disabled).toBe(false)

        // Fresh view_player must have been triggered despite cached.dirty starting false.
        expect(env.fetchView).toHaveBeenCalledTimes(1)

        await act(async () => serverRefresh.resolve(makePlayerView(true, '11')))
        expect(mounted!.queryByLabelText('Claim Player 52')).toBeNull()
        expect((findByLabel(mounted!.baseElement, 'View claim Player 52') as HTMLButtonElement).disabled).toBe(false)

        await act(async () => press(findByLabel(mounted!.baseElement, 'View claim Player 52')))
        expect(env.dismissTo).toHaveBeenCalledExactlyOnceWith('/players?section=waivers')
    })

    it('keeps View claim usable after editing a confirmed claim and refreshes from the server', async () => {
        saveScreenView(overviewScope(), makePlayerView(false, '10'), '10')
        await submitWaiverClaim('member-1', 'league-1', 'player-52', undefined, { bidAmount: 5 })
        await editWaiverClaim('claim-1', 'member-1', { dropPlayerId: null, bidAmount: 11 }, 'league-1')
        await editWaiverBid('claim-1', 'member-1', 12, 'league-1')

        const serverRefresh = Promise.withResolvers<PlayerView>()
        env.fetchView.mockReturnValueOnce(serverRefresh.promise)

        await act(async () => { mounted = render(React.createElement(PlayerDetailScreen)) })
        expect(mounted!.queryByLabelText('Claim Player 52')).toBeNull()
        expect((findByLabel(mounted!.baseElement, 'View claim Player 52') as HTMLButtonElement).disabled).toBe(false)
        expect(env.fetchView).toHaveBeenCalledTimes(1)

        await act(async () => serverRefresh.resolve(makePlayerView(true, '12')))
        expect((findByLabel(mounted!.baseElement, 'View claim Player 52') as HTMLButtonElement).disabled).toBe(false)
    })

    it('never shows stale View claim on return after cancelWaiverClaim confirms', async () => {
        saveScreenView(overviewScope(), makePlayerView(true, '11'), '11')
        await cancelWaiverClaim('claim-1' as Confirmed<'cancel'>, 'member-1', 'league-1', 'player-52')

        const serverRefresh = Promise.withResolvers<PlayerView>()
        env.fetchView.mockReturnValueOnce(serverRefresh.promise)

        await act(async () => { mounted = render(React.createElement(PlayerDetailScreen)) })
        // Stale View claim must not be shown while awaiting post-cancel server confirmation.
        expect(mounted!.queryByLabelText('View claim Player 52')).toBeNull()
        expect(env.fetchView).toHaveBeenCalledTimes(1)

        await act(async () => serverRefresh.resolve(makePlayerView(false, '12')))
        const claimBtn = findByLabel(mounted!.baseElement, 'Claim Player 52') as HTMLButtonElement
        expect(claimBtn.disabled).toBe(false)
    })

    it('never shows View claim after a failed or unanswered claim and switches only after server confirmation', async () => {
        saveScreenView(overviewScope(), makePlayerView(false, '10'), '10')
        env.fetchVersion.mockResolvedValue({ version: '10', changes: [] })

        // Failed claim must not record confirmation.
        env.apiPost.mockRejectedValueOnce(new Error('You already have a roster hold.'))
        await expect(submitWaiverClaim('member-1', 'league-1', 'player-52')).rejects.toThrow('roster hold')

        await act(async () => { mounted = render(React.createElement(PlayerDetailScreen)) })
        expect(mounted!.queryByLabelText('View claim Player 52')).toBeNull()
        expect((findByLabel(mounted!.baseElement, 'Claim Player 52') as HTMLButtonElement).disabled).toBe(false)

        // Unanswered claim in flight must keep Claim until server confirms 200 OK.
        const inFlight = Promise.withResolvers<{ ok: true }>()
        env.apiPost.mockReturnValueOnce(inFlight.promise)
        const submitPromise = submitWaiverClaim('member-1', 'league-1', 'player-52')
        await act(async () => { await Promise.resolve() })
        expect(mounted!.queryByLabelText('View claim Player 52')).toBeNull()
        expect((findByLabel(mounted!.baseElement, 'Claim Player 52') as HTMLButtonElement).disabled).toBe(false)

        // Once the server confirms, View claim appears immediately and refreshes from the server.
        env.fetchView.mockResolvedValueOnce(makePlayerView(true, '11'))
        await act(async () => {
            inFlight.resolve({ ok: true })
            await submitPromise
        })
        expect(mounted!.queryByLabelText('Claim Player 52')).toBeNull()
        expect((findByLabel(mounted!.baseElement, 'View claim Player 52') as HTMLButtonElement).disabled).toBe(false)
    })

    it('refreshes from the server when a claim changes on another device even if the cached overview was clean', async () => {
        applyLeagueVersion('league-1', { version: '10', changes: [] })
        saveScreenView(overviewScope(), makePlayerView(false, '10'), '10')
        env.fetchVersion.mockResolvedValue({ version: '10', changes: [] })

        await act(async () => { mounted = render(React.createElement(PlayerDetailScreen)) })
        expect((findByLabel(mounted!.baseElement, 'Claim Player 52') as HTMLButtonElement).disabled).toBe(false)
        expect(env.fetchView).not.toHaveBeenCalled()

        // A live channel join/reconnect with unchanged league version must not force a view_player read.
        await act(async () => { notifyMemberClaimsChanged('member-1') })
        expect(env.fetchView).not.toHaveBeenCalled()
        expect((findByLabel(mounted!.baseElement, 'Claim Player 52') as HTMLButtonElement).disabled).toBe(false)

        // Another device creates a claim (league_versions advances with topic 'claims' and useMemberClaimsStream notifies).
        env.fetchVersion.mockResolvedValue({
            version: '11',
            changes: [{ version: '11', topic: 'claims', scope: {}, created_at: '2026-12-31T20:00:00Z' }],
        })
        env.fetchView.mockResolvedValueOnce(makePlayerView(true, '11'))
        await act(async () => { notifyMemberClaimsChanged('member-1') })
        expect(env.fetchView).toHaveBeenCalledTimes(1)
        expect((findByLabel(mounted!.baseElement, 'View claim Player 52') as HTMLButtonElement).disabled).toBe(false)

        // Another device cancels the claim (league_versions advances again).
        env.fetchVersion.mockResolvedValue({
            version: '12',
            changes: [{ version: '12', topic: 'claims', scope: {}, created_at: '2026-12-31T20:01:00Z' }],
        })
        env.fetchView.mockResolvedValueOnce(makePlayerView(false, '12'))
        await act(async () => { notifyMemberClaimsChanged('member-1') })
        expect(env.fetchView).toHaveBeenCalledTimes(2)
        expect((findByLabel(mounted!.baseElement, 'Claim Player 52') as HTMLButtonElement).disabled).toBe(false)
    })

    it('checks the server version for an unverified cold disk cache before offering Claim', async () => {
        // Fresh session has leagueVersionSnapshot === '0' while disk cache holds clean version '10' with Claim.
        saveScreenView(overviewScope(), makePlayerView(false, '10'), '10')
        const versionCheck = Promise.withResolvers<{ version: string; changes: unknown[] }>()
        env.fetchVersion.mockReturnValueOnce(versionCheck.promise)
        env.fetchView.mockResolvedValueOnce(makePlayerView(true, '11'))

        await act(async () => { mounted = render(React.createElement(PlayerDetailScreen)) })
        // Must NOT show unverified stale Claim while /version is still checking!
        expect(mounted!.queryByLabelText('Claim Player 52')).toBeNull()
        expect(mounted!.queryByLabelText('Loading player action')).not.toBeNull()

        await act(async () => {
            versionCheck.resolve({
                version: '11',
                changes: [{ version: '11', topic: 'claims', scope: {}, created_at: '2026-12-31T20:00:00Z' }],
            })
        })
        expect(mounted!.queryByLabelText('Claim Player 52')).toBeNull()
        expect((findByLabel(mounted!.baseElement, 'View claim Player 52') as HTMLButtonElement).disabled).toBe(false)
    })

    it('never leaks a confirmed claim across a league or account switch in flight', async () => {
        saveScreenView(overviewScope('league-1', 'member-1', 'player-52', 'user-1'), makePlayerView(false, '10'), '10')
        await submitWaiverClaim('member-1', 'league-1', 'player-52')

        // Switch to League 2 / Member 2 for the same player ID.
        env.leagueId = 'league-2'
        env.memberId = 'member-2'
        env.fetchView.mockResolvedValueOnce(makePlayerView(false, '1'))
        await act(async () => { mounted = render(React.createElement(PlayerDetailScreen)) })
        expect(mounted!.queryByLabelText('View claim Player 52')).toBeNull()
        expect((findByLabel(mounted!.baseElement, 'Claim Player 52') as HTMLButtonElement).disabled).toBe(false)

        // Start a claim for User 1, then switch account in flight before it resolves.
        const inFlight = Promise.withResolvers<{ ok: true }>()
        env.apiPost.mockReturnValueOnce(inFlight.promise)
        const pendingSubmit = submitWaiverClaim('member-2', 'league-2', 'player-52')

        env.userId = 'user-2'
        env.memberId = 'member-other'
        env.fetchView.mockResolvedValueOnce(makePlayerView(false, '2'))
        await act(async () => {
            setSessionOwner('user-2')
            inFlight.resolve({ ok: true })
            await pendingSubmit
            mounted!.rerender(React.createElement(PlayerDetailScreen))
        })
        expect(mounted!.queryByLabelText('View claim Player 52')).toBeNull()
        expect((findByLabel(mounted!.baseElement, 'Claim Player 52') as HTMLButtonElement).disabled).toBe(false)
    })

    it('keeps an action available when refresh fails after confirmation or on a cold load failure', async () => {
        // Refresh failure after confirmed claim keeps View claim usable and shows refresh warning.
        saveScreenView(overviewScope(), makePlayerView(false, '10'), '10')
        await submitWaiverClaim('member-1', 'league-1', 'player-52')
        env.fetchView.mockRejectedValueOnce(new Error('Network down'))

        await act(async () => { mounted = render(React.createElement(PlayerDetailScreen)) })
        expect((findByLabel(mounted!.baseElement, 'View claim Player 52') as HTMLButtonElement).disabled).toBe(false)
        expect(mounted!.baseElement.textContent).toContain('Roster status could not refresh.')

        // Cold load failure with no cached status offers Retry.
        await act(async () => { mounted!.unmount() })
        mounted = undefined
        clearSessionCaches()
        setSessionOwner('user-1')
        env.fetchView.mockRejectedValueOnce(new Error('Server unreachable'))
        await act(async () => { mounted = render(React.createElement(PlayerDetailScreen)) })
        expect((findByLabel(mounted!.baseElement, 'Retry Player 52') as HTMLButtonElement).disabled).toBe(false)
    })
})
