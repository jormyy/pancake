// @vitest-environment happy-dom
import React from 'react'
import { act, render, type RenderResult } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import PlayerDetailScreen from '@/components/screens/player/[id]'
import { PlayerPreparation } from '@/components/navigation/PlayerPreparation'
import { headerPlayer, memberTransactionState } from '@/tests/helpers/fixtures'
import { findByLabel } from '@/tests/helpers/dom-tree'
import { cachedScreenView, clearScreenViews, readScreenView, saveScreenView } from '@/lib/cache/screen-cache'
import { screenScope } from '@/lib/cache/screen-scope'
import { notifyLeagueChange, setLeagueChangesConnected } from '@/lib/league-changes'
import { applyLeagueVersion } from '@/lib/league-version'
import { currentSeasonYear } from '@/lib/shared/season'
import { clearSessionCaches, setSessionOwner } from '@/lib/session-cache-registry'
import { cancelWaiverClaim, editWaiverClaim, submitWaiverClaim } from '@/lib/waivers'
import { notifyMemberClaimsChanged } from '@/lib/claim-updates'
import { preparePlayer } from '@/lib/prepare-player'
import type { Confirmed } from '@/lib/confirmed-action'
import type { PlayerView } from '@/lib/cache/view-types'
import type { PlayerRosterStatus } from '@/lib/roster'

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
    fetchPlayerView: vi.fn(),
    fetchGameLog: vi.fn(),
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
        isAdding: () => false,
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

function playerName(playerId: string): string {
    return `Player ${playerId.replace(/^player-/, '')}`
}

function makePlayerView(
    playerId: string,
    claimPending: boolean,
    version = '10',
    status: PlayerRosterStatus = { status: 'free_agent' },
): PlayerView {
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
        player: { ...headerPlayer({ display_name: playerName(playerId) }), id: playerId } as PlayerView['player'],
        availableSeasons: [currentSeasonYear()],
        averages: null,
        avgFantasyPoints: 0,
        nextProjection: null,
        scoringSettings: { points: 1 },
        pickup: {
            status,
            transactionState: memberTransactionState(),
            claimPending,
            roster: [],
        },
    } as unknown as PlayerView
}

function overviewScope(playerId = env.params.id, leagueId = env.leagueId, memberId = env.memberId, accountId = env.userId) {
    return screenScope('player', leagueId, memberId, { playerId, seasonYear: currentSeasonYear(), section: 'overview' }, accountId)
}

// The game log is a section of its own, so a page opened before has saved both.
function gameLogView(version: string) {
    return { context: makePlayerView('player-52', false, version).context, lines: [], hasMoreGames: false }
}

function savePlayerPage(playerId: string, view: PlayerView, version: string) {
    saveScreenView(overviewScope(playerId), view, version)
    saveScreenView(screenScope('player', env.leagueId, env.memberId, { playerId, seasonYear: currentSeasonYear(), section: 'games', gameLimit: 15 }, env.userId), gameLogView(version), version)
}

function rosterScope(leagueId = env.leagueId, memberId = env.memberId, accountId = env.userId) {
    return screenScope('roster', leagueId, memberId, {}, accountId)
}

function emptyRosterView(version = '10') {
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
        roster: [],
        picks: [],
        claims: [],
        avgMap: {},
        avgStatsMap: {},
        waiverPriority: 1,
        faabBalance: 100,
        slotPlan: { slots: [], assignments: {} },
        transactionState: memberTransactionState(),
        taxiExitPlayerIds: [],
    }
}

let mounted: RenderResult | undefined

beforeEach(() => {
    vi.clearAllMocks()
    env.apiPost.mockReset()
    env.fetchPlayerView.mockReset()
    env.fetchGameLog.mockReset()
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
    applyLeagueVersion('league-1', { version: '10', changes: [] })
    saveScreenView(rosterScope(), emptyRosterView('10'), '10')
    env.fetchVersion.mockResolvedValue({ version: '10', changes: [] })
    env.fetchPlayerView.mockImplementation(async (playerId: string) => makePlayerView(playerId, false, '10'))
    env.fetchGameLog.mockImplementation(async () => gameLogView('10'))
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url.includes('/version?')) {
            const body = await env.fetchVersion(url)
            return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
        }
        if (url.includes('/rpc/view_roster') || url.includes('/views/roster')) {
            const body = emptyRosterView('10')
            const payload = url.includes('/views/') ? { ok: true, view: body } : body
            return new Response(JSON.stringify(payload), { status: 200, headers: { 'Content-Type': 'application/json' } })
        }
        let playerId = env.params.id
        let section: string | undefined
        if (typeof init?.body === 'string') {
            try {
                const parsed = JSON.parse(init.body) as { p_params?: { playerId?: string; section?: string } }
                section = parsed.p_params?.section
                if (parsed.p_params?.playerId) playerId = parsed.p_params.playerId
            } catch {}
        } else {
            const match = /params=([^&]+)/.exec(url)
            if (match) {
                try {
                    const parsed = JSON.parse(decodeURIComponent(match[1])) as { playerId?: string }
                    if (parsed.playerId) playerId = parsed.playerId
                } catch {}
            }
        }
        const body = section === 'games' ? await env.fetchGameLog(playerId) : await env.fetchPlayerView(playerId, url)
        const payload = url.includes('/views/') ? { ok: true, view: body } : body
        return new Response(JSON.stringify(payload), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }))
})

afterEach(async () => {
    await act(async () => { mounted?.unmount() })
    mounted = undefined
    clearSessionCaches()
    vi.unstubAllGlobals()
})

describe('PlayerDetailScreen claim continuity through real data hooks', () => {
    it('invalidates a pre-claim view_player reply that lands after claim confirmation and never shows Claim again', async () => {
        // Submit a claim, open the player page before commit so its reply lands after confirmation.
        const claimInFlight = Promise.withResolvers<{ ok: true }>()
        env.apiPost.mockReturnValueOnce(claimInFlight.promise)
        const preClaimRead = Promise.withResolvers<PlayerView>()
        const postClaimRead = Promise.withResolvers<PlayerView>()
        env.fetchPlayerView
            .mockReturnValueOnce(preClaimRead.promise)
            .mockReturnValueOnce(postClaimRead.promise)

        const pendingSubmit = submitWaiverClaim('member-1', 'league-1', 'player-52', undefined, { bidAmount: 9 })

        // Open the player page while the claim POST is still in flight; real usePlayerScreenData + useScreenView start read #1.
        await act(async () => { mounted = render(React.createElement(PlayerDetailScreen)) })
        expect(env.fetchPlayerView).toHaveBeenCalledTimes(1)
        expect(mounted!.queryByLabelText('Claim Player 52')).toBeNull()

        // Claim commits on the server while pre-claim view_player #1 is still in flight.
        await act(async () => {
            claimInFlight.resolve({ ok: true })
            await pendingSubmit
        })
        expect(mounted!.queryByLabelText(/Claim Player/)).toBeNull()
        expect((findByLabel(mounted!.baseElement, 'View claim Player') as HTMLButtonElement).disabled).toBe(false)

        // Pre-claim view_player #1 (claimPending: false) finally lands after confirmation.
        await act(async () => {
            preClaimRead.resolve(makePlayerView('player-52', false, '10'))
            await Promise.resolve()
        })

        // Stale reply must be invalidated immediately, must never show usable Claim, and must trigger post-claim read #2.
        expect(mounted!.queryByLabelText('Claim Player 52')).toBeNull()
        expect((findByLabel(mounted!.baseElement, 'View claim Player 52') as HTMLButtonElement).disabled).toBe(false)
        expect(cachedScreenView<PlayerView>(overviewScope('player-52'))?.dirty).toBe(true)
        expect(env.fetchPlayerView).toHaveBeenCalledTimes(2)

        // Even if the user leaves and returns before post-claim read #2 resolves, usable Claim must NEVER return.
        const returnRead = Promise.withResolvers<PlayerView>()
        env.fetchPlayerView.mockReturnValueOnce(returnRead.promise)
        await act(async () => { mounted!.unmount() })
        mounted = undefined
        await act(async () => { mounted = render(React.createElement(PlayerDetailScreen)) })
        expect(mounted!.queryByLabelText('Claim Player 52')).toBeNull()
        expect((findByLabel(mounted!.baseElement, 'View claim Player 52') as HTMLButtonElement).disabled).toBe(false)

        await act(async () => { returnRead.resolve(makePlayerView('player-52', true, '11')) })
        expect(mounted!.queryByLabelText('Claim Player 52')).toBeNull()
        expect((findByLabel(mounted!.baseElement, 'View claim Player 52') as HTMLButtonElement).disabled).toBe(false)
    })

    it('never exposes usable Claim across rapid create, edit, cancel, and recreate with an overlapping stale read', async () => {
        await submitWaiverClaim('member-1', 'league-1', 'player-52', undefined, { bidAmount: 5 })
        await editWaiverClaim('claim-1', 'member-1', { dropPlayerId: null, bidAmount: 8 }, 'league-1')
        await cancelWaiverClaim('claim-1' as Confirmed<'cancel'>, 'member-1', 'league-1', 'player-52')

        // Page opens right after cancel (read #1 starts before the new claim commits and will return claimPending: false).
        const staleCancelRead = Promise.withResolvers<PlayerView>()
        const freshRecreateRead = Promise.withResolvers<PlayerView>()
        env.fetchPlayerView
            .mockReturnValueOnce(staleCancelRead.promise)
            .mockReturnValueOnce(freshRecreateRead.promise)

        await act(async () => { mounted = render(React.createElement(PlayerDetailScreen)) })
        expect(env.fetchPlayerView).toHaveBeenCalledTimes(1)

        // New claim confirms before staleCancelRead answers.
        await act(async () => { await submitWaiverClaim('member-1', 'league-1', 'player-52', undefined, { bidAmount: 12 }) })
        expect((findByLabel(mounted!.baseElement, 'View claim Player') as HTMLButtonElement).disabled).toBe(false)

        // Stale post-cancel reply lands after the recreate confirmation.
        await act(async () => {
            staleCancelRead.resolve(makePlayerView('player-52', false, '12'))
            await Promise.resolve()
        })
        expect(mounted!.queryByLabelText('Claim Player 52')).toBeNull()
        expect((findByLabel(mounted!.baseElement, 'View claim Player 52') as HTMLButtonElement).disabled).toBe(false)
        expect(cachedScreenView<PlayerView>(overviewScope('player-52'))?.dirty).toBe(true)
        expect(env.fetchPlayerView).toHaveBeenCalledTimes(2)

        await act(async () => { freshRecreateRead.resolve(makePlayerView('player-52', true, '13')) })
        expect(mounted!.queryByLabelText('Claim Player 52')).toBeNull()
        expect((findByLabel(mounted!.baseElement, 'View claim Player 52') as HTMLButtonElement).disabled).toBe(false)
    })

    it('never forces a view_player read on return to saved Claim, Lineup, or Trade pages after a live channel join or reconnect', async () => {
        savePlayerPage('player-52', makePlayerView('player-52', false, '10', { status: 'free_agent' }), '10')
        savePlayerPage('player-77', makePlayerView('player-77', false, '10', { status: 'mine', rosterPlayerId: 'rp-77', isOnTaxi: false }), '10')
        savePlayerPage('player-88', makePlayerView('player-88', false, '10', { status: 'taken', ownerTeamName: 'Rival', isOnTaxi: false }), '10')

        // 1. Live channel joins while league-changes is connected and fresh: zero /version and zero view_player reads.
        setLeagueChangesConnected('league-1', true)
        notifyLeagueChange('league-1', { topic: 'version', scopes: null, version: '10', changes: [] })
        notifyMemberClaimsChanged('member-1')

        env.params = { id: 'player-52' }
        await act(async () => { mounted = render(React.createElement(PlayerDetailScreen)) })
        expect((findByLabel(mounted!.baseElement, 'Claim Player 52') as HTMLButtonElement).disabled).toBe(false)
        expect(env.fetchVersion).not.toHaveBeenCalled()
        expect(env.fetchPlayerView).not.toHaveBeenCalled()
        await act(async () => { mounted!.unmount() })
        mounted = undefined

        // 2. Disconnect + reconnect with unchanged version: checks /version once on first return, zero view_player reads across all three players.
        setLeagueChangesConnected('league-1', false)
        notifyMemberClaimsChanged('member-1')

        env.params = { id: 'player-52' }
        await act(async () => { mounted = render(React.createElement(PlayerDetailScreen)) })
        expect((findByLabel(mounted!.baseElement, 'Claim Player 52') as HTMLButtonElement).disabled).toBe(false)
        expect(env.fetchVersion).toHaveBeenCalledTimes(1)
        expect(env.fetchPlayerView).not.toHaveBeenCalled()
        await act(async () => { mounted!.unmount() })
        mounted = undefined

        env.params = { id: 'player-77' }
        await act(async () => { mounted = render(React.createElement(PlayerDetailScreen)) })
        expect((findByLabel(mounted!.baseElement, 'Lineup Player 77') as HTMLButtonElement).disabled).toBe(false)
        expect(env.fetchVersion).toHaveBeenCalledTimes(1)
        expect(env.fetchPlayerView).not.toHaveBeenCalled()
        await act(async () => { mounted!.unmount() })
        mounted = undefined

        env.params = { id: 'player-88' }
        await act(async () => { mounted = render(React.createElement(PlayerDetailScreen)) })
        expect((findByLabel(mounted!.baseElement, 'Trade Player 88') as HTMLButtonElement).disabled).toBe(false)
        expect(env.fetchVersion).toHaveBeenCalledTimes(1)
        expect(env.fetchPlayerView).not.toHaveBeenCalled()
        expect(env.fetchGameLog).not.toHaveBeenCalled()
    })

    it('keeps View claim usable on a fresh open after the claim live echo or cancelling a different player, even when the read fails', async () => {
        // Confirm claim on player-52 and player-53 with NO prior cached player-52 view.
        await submitWaiverClaim('member-1', 'league-1', 'player-52', undefined, { bidAmount: 6 })
        await submitWaiverClaim('member-1', 'league-1', 'player-53', undefined, { bidAmount: 4 })

        // Live echo arrives for the member's own claims, then the other player's claim is cancelled.
        notifyMemberClaimsChanged('member-1')
        await cancelWaiverClaim('claim-53' as Confirmed<'cancel'>, 'member-1', 'league-1', 'player-53')

        // Open player-52 fresh while view_player is pending, then let the read fail.
        const pendingRead = Promise.withResolvers<PlayerView>()
        env.fetchPlayerView.mockReturnValueOnce(pendingRead.promise)
        env.params = { id: 'player-52' }
        await act(async () => { mounted = render(React.createElement(PlayerDetailScreen)) })

        // Must show View claim immediately (never blank placeholder or Claim), and stay View claim (never Retry) if the read fails.
        expect(mounted!.queryByLabelText(/Claim Player/)).toBeNull()
        expect((findByLabel(mounted!.baseElement, 'View claim Player') as HTMLButtonElement).disabled).toBe(false)
        expect(env.fetchPlayerView).toHaveBeenCalledTimes(1)

        await act(async () => {
            pendingRead.reject(new Error('Network down'))
            await Promise.resolve()
        })
        expect(mounted!.queryByLabelText(/Retry Player/)).toBeNull()
        expect((findByLabel(mounted!.baseElement, 'View claim Player') as HTMLButtonElement).disabled).toBe(false)
        expect(mounted!.baseElement.textContent).toContain('Roster status could not refresh.')

        // Meanwhile player-53 (which WAS cancelled) must not show stale View claim and must refresh to Claim.
        await act(async () => { mounted!.unmount() })
        mounted = undefined
        savePlayerPage('player-53', makePlayerView('player-53', true, '11'), '11')
        const cancelRefresh = Promise.withResolvers<PlayerView>()
        env.fetchPlayerView.mockReturnValueOnce(cancelRefresh.promise)
        env.params = { id: 'player-53' }
        await act(async () => { mounted = render(React.createElement(PlayerDetailScreen)) })
        expect(mounted!.queryByLabelText('View claim Player 53')).toBeNull()
        await act(async () => { cancelRefresh.resolve(makePlayerView('player-53', false, '12')) })
        expect((findByLabel(mounted!.baseElement, 'Claim Player 53') as HTMLButtonElement).disabled).toBe(false)
    })

    it('updates via version check through real hooks when another device creates or cancels a claim', async () => {
        savePlayerPage('player-52', makePlayerView('player-52', false, '10'), '10')
        await act(async () => { mounted = render(React.createElement(PlayerDetailScreen)) })
        expect((findByLabel(mounted!.baseElement, 'Claim Player 52') as HTMLButtonElement).disabled).toBe(false)
        expect(env.fetchPlayerView).not.toHaveBeenCalled()

        env.fetchVersion.mockResolvedValue({
            version: '11',
            changes: [{ version: '11', topic: 'claims', scope: {}, created_at: '2026-12-31T20:00:00Z' }],
        })
        env.fetchPlayerView.mockResolvedValueOnce(makePlayerView('player-52', true, '11'))
        await act(async () => { notifyMemberClaimsChanged('member-1') })
        expect((findByLabel(mounted!.baseElement, 'View claim Player 52') as HTMLButtonElement).disabled).toBe(false)
        expect(env.fetchPlayerView).toHaveBeenCalledTimes(1)

        env.fetchVersion.mockResolvedValue({
            version: '12',
            changes: [{ version: '12', topic: 'claims', scope: {}, created_at: '2026-12-31T20:01:00Z' }],
        })
        env.fetchPlayerView.mockResolvedValueOnce(makePlayerView('player-52', false, '12'))
        await act(async () => { notifyMemberClaimsChanged('member-1') })
        expect((findByLabel(mounted!.baseElement, 'Claim Player 52') as HTMLButtonElement).disabled).toBe(false)
        expect(env.fetchPlayerView).toHaveBeenCalledTimes(2)
    })

    it('discards an already-cached pre-claim reply landing after confirmation on a kept page without showing Claim again', async () => {
        // Seed a cached overview and let a pre-claim read be in flight when a claim confirms on a modal above the kept page.
        savePlayerPage('player-52', makePlayerView('player-52', false, '10'), '10')
        await act(async () => { mounted = render(React.createElement(PlayerDetailScreen)) })
        expect((findByLabel(mounted!.baseElement, 'Claim Player 52') as HTMLButtonElement).disabled).toBe(false)

        // Trigger a dirty refresh (simulating a background refresh starting before the claim commits).
        const preClaimBg = Promise.withResolvers<PlayerView>()
        const postClaimBg = Promise.withResolvers<PlayerView>()
        env.fetchPlayerView
            .mockReturnValueOnce(preClaimBg.promise)
            .mockReturnValueOnce(postClaimBg.promise)
        env.fetchVersion.mockResolvedValue({
            version: '11',
            changes: [{ version: '11', topic: 'claims', scope: {}, created_at: '2026-12-31T20:00:00Z' }],
        })
        await act(async () => { notifyMemberClaimsChanged('member-1') })
        expect(env.fetchPlayerView).toHaveBeenCalledTimes(1)

        // Claim confirms on the server (version advances to 12) while preClaimBg is still in flight.
        env.fetchVersion.mockResolvedValue({
            version: '12',
            changes: [{ version: '12', topic: 'claims', scope: {}, created_at: '2026-12-31T20:01:00Z' }],
        })
        env.fetchPlayerView.mockImplementation(async (playerId: string) => makePlayerView(playerId, true, '12'))
        await act(async () => { await submitWaiverClaim('member-1', 'league-1', 'player-52', undefined, { bidAmount: 15 }) })
        expect(mounted!.queryByLabelText('Claim Player 52')).toBeNull()
        expect((findByLabel(mounted!.baseElement, 'View claim Player 52') as HTMLButtonElement).disabled).toBe(false)

        // Pre-claim reply lands with claimPending: false — must be invalidated and re-fetched, never showing usable Claim.
        await act(async () => {
            preClaimBg.resolve(makePlayerView('player-52', false, '11'))
            await Promise.resolve()
        })
        expect(mounted!.queryByLabelText('Claim Player 52')).toBeNull()
        expect((findByLabel(mounted!.baseElement, 'View claim Player 52') as HTMLButtonElement).disabled).toBe(false)
        expect(env.fetchPlayerView).toHaveBeenCalledTimes(2)

        await act(async () => { postClaimBg.resolve(makePlayerView('player-52', true, '12')) })
        expect(mounted!.queryByLabelText('Claim Player 52')).toBeNull()
        expect((findByLabel(mounted!.baseElement, 'View claim Player 52') as HTMLButtonElement).disabled).toBe(false)
    })

    it('reads a player once when a press starts the read after an earlier claim, before or after the page opens', async () => {
        await submitWaiverClaim('member-1', 'league-1', 'player-9', undefined, { bidAmount: 5 })
        const app = (page: boolean) => React.createElement(React.Fragment, null, React.createElement(PlayerPreparation), page && React.createElement(PlayerDetailScreen))
        await act(async () => { mounted = render(app(false)) })
        await act(async () => { preparePlayer('player-52') })
        expect(env.fetchPlayerView).toHaveBeenCalledTimes(1)
        await act(async () => { mounted!.rerender(app(true)) })
        expect((findByLabel(mounted!.baseElement, 'Claim Player 52') as HTMLButtonElement).disabled).toBe(false)
        expect(env.fetchPlayerView).toHaveBeenCalledTimes(1)

        await act(async () => { mounted!.rerender(app(false)) })
        await act(async () => { clearScreenViews() })
        const reply = Promise.withResolvers<PlayerView>()
        env.fetchPlayerView.mockReturnValueOnce(reply.promise)
        await act(async () => { preparePlayer('player-52') })
        await act(async () => { mounted!.rerender(app(true)) })
        await act(async () => { reply.resolve(makePlayerView('player-52', false)) })
        expect((findByLabel(mounted!.baseElement, 'Claim Player 52') as HTMLButtonElement).disabled).toBe(false)
        expect(env.fetchPlayerView).toHaveBeenCalledTimes(2)
    })

    it.each([
        ['a press', () => preparePlayer('player-52')],
        ['another reader', () => { void readScreenView(overviewScope('player-52')) }],
    ])('never offers Claim again from a read %s started before the claim, however often the player is pressed after it', async (_source, startRead) => {
        const app = (page: boolean) => React.createElement(React.Fragment, null, React.createElement(PlayerPreparation), page && React.createElement(PlayerDetailScreen))
        const beforeClaim = Promise.withResolvers<PlayerView>()
        env.fetchPlayerView.mockReturnValueOnce(beforeClaim.promise)
        env.fetchPlayerView.mockImplementation(async (playerId: string) => makePlayerView(playerId, true))
        await act(async () => { mounted = render(app(false)) })
        await act(async () => { startRead() })
        await act(async () => { await submitWaiverClaim('member-1', 'league-1', 'player-52', undefined, { bidAmount: 5 }) })
        await act(async () => { preparePlayer('player-52') })
        expect(env.fetchPlayerView).toHaveBeenCalledTimes(1)

        await act(async () => { beforeClaim.resolve(makePlayerView('player-52', false)) })
        await act(async () => { mounted!.rerender(app(true)) })
        expect(mounted!.queryByLabelText('Claim Player 52')).toBeNull()
        expect((findByLabel(mounted!.baseElement, 'View claim Player 52') as HTMLButtonElement).disabled).toBe(false)
    })
})
