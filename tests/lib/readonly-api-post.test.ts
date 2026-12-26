// @vitest-environment happy-dom
import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LeagueInfo } from '@/types/app'

// Read-only POST previews must not wipe cached league screens, fire redundant
// /version or view_trades refetches, add API PWA update holds, or enqueue
// offline mutations.

const ACCOUNT_ID = 'account-readonly-test'
const LEAGUE_A = '11111111-1111-4111-8111-111111111111'
const LEAGUE_B = '22222222-2222-4222-8222-222222222222'
const LEAGUE_C = '33333333-3333-4333-8333-333333333333'
const MEMBER_A = '44444444-4444-4444-8444-444444444444'
const MEMBER_B = '55555555-5555-4555-8555-555555555555'
const TRADE_ID = '66666666-6666-4666-8666-666666666666'

const commissionerLeague: LeagueInfo = {
    id: LEAGUE_A,
    name: 'Test Dynasty League',
    invite_code: null,
    status: 'setup',
    commissioner_id: ACCOUNT_ID,
    auction_budget: 200,
    scoring_settings: { points: 1 },
    playoff_start_week: 20,
    roster_size: 20,
    ir_slots: 2,
    taxi_slots: 0,
    weekly_add_limit: 0,
    waiver_mode: 'faab',
    faab_starting_budget: 100,
    trade_veto_mode: 'member_vote',
    trade_veto_window_hours: 24,
    trade_veto_threshold_percent: 50,
}

const mocks = vi.hoisted(() => ({
    updateLeagueConfiguration: vi.fn(),
    showAlert: vi.fn(),
    showSuccess: vi.fn(),
    confirmAction: vi.fn(),
}))

vi.mock('@/lib/navigation', () => ({ useIsFocused: () => true }))
vi.mock('@/contexts/panel-activity', () => ({ usePanelActivity: () => true }))
vi.mock('@/lib/supabase', () => ({
    supabase: {
        auth: {
            getSession: vi.fn(async () => ({
                data: { session: { access_token: 'tok-test', user: { id: ACCOUNT_ID } } },
                error: null,
            })),
        },
        from: vi.fn(),
        removeChannel: vi.fn(),
    },
    readStoredAuthState: () => ({ status: 'missing', session: null }),
}))
vi.mock('@/lib/realtime', () => ({
    subscribeToTableChanges: vi.fn(),
    unsubscribeFromTableChanges: vi.fn(),
}))
vi.mock('@/lib/league', () => ({
    fetchUserLeagues: vi.fn(async () => [{ role: 'commissioner', leagues: commissionerLeague }]),
    getLineupSlots: vi.fn(async () => []),
    getLeagueMembers: vi.fn(async () => [{ id: MEMBER_A, team_name: 'Team A' }]),
    getLeaguePlayoffCalendar: vi.fn(async () => ({
        seasonYear: 2027,
        weeks: Array.from({ length: 24 }, (_, index) => index + 1),
    })),
    updateLeagueConfiguration: mocks.updateLeagueConfiguration,
}))
vi.mock('@/lib/alert', () => ({
    showAlert: mocks.showAlert,
    showSuccess: mocks.showSuccess,
    confirmAction: mocks.confirmAction,
}))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function setOnline(online: boolean): void {
    Object.defineProperty(window.navigator, 'onLine', {
        configurable: true,
        get: () => online,
    })
}

function pwaHoldReasons(): string[] {
    const holds = (window as Window & { __pancakePwaHolds?: Map<symbol, { reason: string }> }).__pancakePwaHolds
    return holds ? [...holds.values()].map(entry => entry.reason) : []
}

async function flushAsync(): Promise<void> {
    for (let i = 0; i < 6; i++) {
        await Promise.resolve()
        await new Promise(resolve => setTimeout(resolve, 0))
    }
}

async function loadRuntime() {
    vi.resetModules()
    const [
        sessionRegistry,
        screenCache,
        leagueChanges,
        leagueVersion,
        mutationQueue,
        pwaGuard,
        sharedApi,
        tradeLegality,
        dynastyAnalysis,
        webPush,
        rookieDraft,
        commissionerResource,
        screenViewHook,
    ] = await Promise.all([
        import('@/lib/session-cache-registry'),
        import('@/lib/cache/screen-cache'),
        import('@/lib/league-changes'),
        import('@/lib/league-version'),
        import('@/lib/cache/mutation-queue'),
        import('@/lib/pwa-update-guard'),
        import('@/lib/shared/api'),
        import('@/lib/trade-legality'),
        import('@/hooks/use-dynasty-trade-analysis'),
        import('@/lib/web-push'),
        import('@/lib/rookieDraft'),
        import('@/hooks/use-commissioner-settings-resource'),
        import('@/hooks/use-screen-view'),
    ])
    sessionRegistry.setSessionOwner(ACCOUNT_ID)
    sessionRegistry.clearSessionCaches(true)
    screenCache.clearScreenViews()
    return {
        ...sessionRegistry,
        ...screenCache,
        ...leagueChanges,
        ...leagueVersion,
        ...mutationQueue,
        ...pwaGuard,
        ...sharedApi,
        ...tradeLegality,
        ...dynastyAnalysis,
        ...webPush,
        ...rookieDraft,
        ...commissionerResource,
        ...screenViewHook,
    }
}

const sampleAnalysis = {
    strategy: 'overall' as const,
    teams: [],
    assets: [],
    sources: [],
    confidence: 0.8,
    missingInputs: [],
    assumptions: [],
}

function makeQuote(id = 'quote-1') {
    const now = Date.now()
    return {
        id,
        seasonYear: 2027,
        modelVersion: 'test-v1',
        inputVersion: id,
        createdAt: new Date(now).toISOString(),
        expiresAt: new Date(now + 600_000).toISOString(),
        analysis: sampleAnalysis,
    }
}

function makeRevaluation() {
    const now = Date.now()
    return {
        tradeId: TRADE_ID,
        seasonYear: 2027,
        modelVersion: 'test-v1',
        inputVersion: 'reval-1',
        createdAt: new Date(now).toISOString(),
        expiresAt: new Date(now + 600_000).toISOString(),
        analysis: sampleAnalysis,
    }
}

function routeResponse(url: string): Response {
    if (url.includes('/version')) {
        return Response.json({ version: '5', changes: [] })
    }
    if (url.includes('/rest/v1/rpc/view_trades')) {
        return Response.json({
            context: { leagueId: LEAGUE_A, memberId: MEMBER_A, seasonId: 'season-1', seasonYear: 2027, weekNumber: 1, today: '2026-11-01', version: '5', stale: false },
            trades: [{ id: TRADE_ID, status: 'pending' }],
        })
    }
    if (url.endsWith('/trades/legality')) {
        return Response.json({ teams: [] })
    }
    if (url.endsWith('/trades/estimate')) {
        return Response.json({ ok: true, quote: makeQuote() })
    }
    if (url.endsWith(`/trades/${TRADE_ID}/revalue`)) {
        return Response.json({ ok: true, revaluation: makeRevaluation() })
    }
    if (url.endsWith('/profile/web-push/config')) {
        return Response.json({ ok: true, publicKey: 'BPcMbnWQL5GOYX_5LKZXT6sLmHiMsJSiEvIFvfcDvX7IZ9qqtq68onpTPEYmyxSQNiH7UD_98AUcQ12kBoxz_0s' })
    }
    if (url.endsWith('/draft/rookie-start-warning')) {
        return Response.json({
            ok: true,
            warning: {
                code: null,
                openingNightCutoff: null,
                estimatedFinishAt: '2026-10-15T20:00:00Z',
                remainingPicks: 30,
                timerSeconds: 60,
            },
        })
    }
    if (url.endsWith('/league/playoff-fit')) {
        return Response.json({
            status: 'does-not-fit',
            lastAvailableWeek: 23,
            requiredWeeks: 2,
            endWeek: 24,
        })
    }
    throw new Error(`Unexpected fetch URL: ${url}`)
}

beforeEach(() => {
    vi.clearAllMocks()
    window.localStorage.clear()
    setOnline(true)
})

afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    window.localStorage.clear()
    setOnline(true)
})

describe('read-only POST callers use apiReadPost', () => {
    it('keeps all 6 cached league screens clean with zero /version, view_trades, localStorage writes, or PWA holds during trade previews and analysis', async () => {
        const rt = await loadRuntime()
        const requests: string[] = []
        const heldDuringFetch: { url: string; held: boolean }[] = []

        vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
            const url = String(input)
            requests.push(url)
            heldDuringFetch.push({ url, held: rt.isPwaUpdateHeld() })
            return routeResponse(url)
        }))

        const screens = ['home', 'roster', 'players', 'trades', 'trade-block', 'league'] as const
        const scopes = screens.map(screen => ({
            accountId: ACCOUNT_ID,
            leagueId: LEAGUE_A,
            memberId: MEMBER_A,
            seasonId: 'season-1',
            screen,
        }))

        rt.setLeagueChangesConnected(LEAGUE_A, true)
        rt.applyLeagueVersion(LEAGUE_A, { version: '5', changes: [] })
        for (const scope of scopes) {
            rt.saveScreenView(scope, { screen: scope.screen, trades: [{ id: TRADE_ID }] }, '5')
        }

        const tradesScope = scopes.find(s => s.screen === 'trades')!
        let tradesRenderer!: ReactTestRenderer
        const TradesProbe = () => {
            rt.useScreenView(tradesScope)
            return null
        }
        await act(async () => {
            tradesRenderer = create(React.createElement(TradesProbe))
        })
        // The mounted Trades screen revalidates its cached view once in the background, after two frames and 100ms.
        // Let that check finish before measuring, so a slow run cannot count it against the previews.
        await vi.waitFor(() => expect(requests.some(url => url.includes('/version'))).toBe(true))
        await act(async () => {
            await flushAsync()
        })

        requests.length = 0
        heldDuringFetch.length = 0
        const setItemSpy = vi.spyOn(Storage.prototype, 'setItem')

        try {
            await act(async () => {
                for (let i = 0; i < 3; i++) {
                    await rt.previewTradeLegality({ leagueId: LEAGUE_A, items: [] })
                }
                await flushAsync()
            })

            let latestAnalysis: ReturnType<typeof rt.useDynastyTradeAnalysis> | null = null
            const AnalysisProbe = ({ tradeId }: { tradeId?: string }) => {
                latestAnalysis = rt.useDynastyTradeAnalysis({
                    enabled: true,
                    leagueId: LEAGUE_A,
                    memberId: MEMBER_A,
                    tradeId,
                    scoringSettings: { points: 1 },
                    teams: 10,
                    faabBudget: 100,
                    participants: [],
                    items: [{ kind: 'faab', fromMemberId: MEMBER_A, toMemberId: MEMBER_B, faabAmount: 10 }],
                })
                return null
            }

            let analysisRenderer!: ReactTestRenderer
            await act(async () => {
                analysisRenderer = create(React.createElement(AnalysisProbe, { tradeId: TRADE_ID }))
            })
            await act(async () => {
                await flushAsync()
            })
            expect(latestAnalysis!.analysis).not.toBeNull()

            await act(async () => {
                analysisRenderer.update(React.createElement(AnalysisProbe, {}))
            })
            await act(async () => {
                await flushAsync()
            })
            expect(latestAnalysis!.quote?.id).toBe('quote-1')

            await act(async () => {
                analysisRenderer.unmount()
            })
            await act(async () => {
                await flushAsync()
            })

            const paths = requests.map(url => new URL(url).pathname)
            expect(paths).toEqual([
                '/functions/v1/api/trades/legality',
                '/functions/v1/api/trades/legality',
                '/functions/v1/api/trades/legality',
                `/functions/v1/api/trades/${TRADE_ID}/revalue`,
                '/functions/v1/api/trades/estimate',
            ])
            expect(requests.filter(url => url.includes('/version'))).toEqual([])
            expect(requests.filter(url => url.includes('view_trades'))).toEqual([])
            expect(setItemSpy).not.toHaveBeenCalled()
            expect(heldDuringFetch.every(entry => !entry.held)).toBe(true)
            expect(rt.isPwaUpdateHeld()).toBe(false)

            for (const scope of scopes) {
                expect(rt.cachedScreenView(scope)?.dirty).toBe(false)
                const raw = window.localStorage.getItem(rt.screenCacheKey(scope))
                expect(raw).not.toBeNull()
                expect((JSON.parse(raw!) as { dirty: boolean }).dirty).toBe(false)
            }
        } finally {
            setItemSpy.mockRestore()
            await act(async () => { tradesRenderer.unmount() })
        }
    })

    it('fires zero /version checks, cache wipes, or API PWA holds for web-push config, rookie start warning, and playoff fit across cached leagues', async () => {
        const rt = await loadRuntime()
        const requests: string[] = []
        const holdsByPath: { path: string; reasons: string[] }[] = []

        vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
            const url = String(input)
            requests.push(url)
            holdsByPath.push({ path: new URL(url).pathname, reasons: pwaHoldReasons() })
            return routeResponse(url)
        }))

        const leagueIds = [LEAGUE_A, LEAGUE_B, LEAGUE_C]
        const scopes = leagueIds.map(leagueId => ({
            accountId: ACCOUNT_ID,
            leagueId,
            memberId: MEMBER_A,
            seasonId: `season-${leagueId}`,
            screen: 'home' as const,
        }))
        for (const scope of scopes) {
            rt.applyLeagueVersion(scope.leagueId, { version: '5', changes: [] })
            rt.saveScreenView(scope, { screen: 'home' }, '5')
        }

        let settings!: ReturnType<typeof rt.useCommissionerSettingsResource>
        const SettingsProbe = () => {
            settings = rt.useCommissionerSettingsResource({
                league: commissionerLeague,
                ownerId: ACCOUNT_ID,
                isCommissioner: true,
                refresh: vi.fn(async () => undefined),
                onSaved: vi.fn(),
            })
            return null
        }
        let renderer!: ReactTestRenderer
        await act(async () => {
            renderer = create(React.createElement(SettingsProbe))
        })
        await act(async () => {
            await flushAsync()
        })

        const setItemSpy = vi.spyOn(Storage.prototype, 'setItem')
        try {
            const key = await rt.getWebPushPublicKey()
            expect(key).toBeTruthy()

            const warning = await rt.getRookieStartWarning(LEAGUE_A, { timerSeconds: 60, rounds: 3 })
            expect(warning.code).toBeNull()

            await act(async () => { settings.updateField('playoffWeek', '23') })
            await act(async () => { await settings.save() })
            await flushAsync()

            const paths = requests.map(url => new URL(url).pathname)
            expect(paths).toEqual([
                '/functions/v1/api/profile/web-push/config',
                '/functions/v1/api/draft/rookie-start-warning',
                '/functions/v1/api/league/playoff-fit',
            ])
            expect(requests.filter(url => url.includes('/version'))).toEqual([])
            expect(setItemSpy).not.toHaveBeenCalled()
            // Unsaved form edits legitimately hold 'league settings form'; none of the three reads may add an API hold.
            expect(holdsByPath).toEqual([
                { path: '/functions/v1/api/profile/web-push/config', reasons: [] },
                { path: '/functions/v1/api/draft/rookie-start-warning', reasons: [] },
                { path: '/functions/v1/api/league/playoff-fit', reasons: ['league settings form'] },
            ])
            expect(mocks.updateLeagueConfiguration).not.toHaveBeenCalled()

            for (const scope of scopes) {
                expect(rt.cachedScreenView(scope)?.dirty).toBe(false)
            }
        } finally {
            setItemSpy.mockRestore()
            await act(async () => { renderer.unmount() })
        }
    })

    it('never queues offline reads and bypasses a stuck pending mutation for all 6 read-only callers', async () => {
        const rt = await loadRuntime()

        setOnline(false)
        vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch') }))

        await expect(rt.previewTradeLegality({ leagueId: LEAGUE_A, items: [] })).rejects.toThrow()
        await expect(rt.getRookieStartWarning(LEAGUE_A, { timerSeconds: 60, rounds: 3 })).rejects.toThrow()
        await expect(rt.getWebPushPublicKey()).rejects.toThrow()
        expect(rt.pendingMutations(ACCOUNT_ID)).toEqual([])

        const stuckWrite = rt.apiPost('/waivers/claims', { leagueId: LEAGUE_A, memberId: MEMBER_A })
        const stuckFailure = expect(stuckWrite).rejects.toThrow('Player already rostered')
        expect(rt.pendingMutations(ACCOUNT_ID)).toHaveLength(1)

        setOnline(true)
        const requests: string[] = []
        vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
            const url = String(input)
            requests.push(url)
            if (url.endsWith('/waivers/claims')) {
                return Response.json({ ok: false, error: 'Player already rostered' }, { status: 409 })
            }
            return routeResponse(url)
        }))
        await rt.replayMutations()
        await stuckFailure
        expect(rt.pendingMutations(ACCOUNT_ID)).toHaveLength(1)
        expect(rt.pendingMutations(ACCOUNT_ID)[0]?.status).toBe('failed')

        requests.length = 0

        await expect(rt.previewTradeLegality({ leagueId: LEAGUE_A, items: [] })).resolves.toEqual([])
        await expect(rt.getWebPushPublicKey()).resolves.toBeTruthy()
        await expect(rt.getRookieStartWarning(LEAGUE_A, { timerSeconds: 60, rounds: 3 })).resolves.toMatchObject({ code: null })

        let latestAnalysis: ReturnType<typeof rt.useDynastyTradeAnalysis> | null = null
        const AnalysisProbe = ({ tradeId }: { tradeId?: string }) => {
            latestAnalysis = rt.useDynastyTradeAnalysis({
                enabled: true,
                leagueId: LEAGUE_A,
                memberId: MEMBER_A,
                tradeId,
                scoringSettings: { points: 1 },
                teams: 10,
                faabBudget: 100,
                participants: [],
                items: [{ kind: 'faab', fromMemberId: MEMBER_A, toMemberId: MEMBER_B, faabAmount: 10 }],
            })
            return null
        }
        let analysisRenderer!: ReactTestRenderer
        await act(async () => {
            analysisRenderer = create(React.createElement(AnalysisProbe, { tradeId: TRADE_ID }))
        })
        await act(async () => {
            await flushAsync()
        })
        expect(latestAnalysis!.loading).toBe(false)
        expect(latestAnalysis!.analysis).not.toBeNull()

        await act(async () => {
            analysisRenderer.update(React.createElement(AnalysisProbe, {}))
        })
        await act(async () => {
            await flushAsync()
        })
        expect(latestAnalysis!.loading).toBe(false)
        expect(latestAnalysis!.quote?.id).toBe('quote-1')
        await act(async () => { analysisRenderer.unmount() })

        let settings!: ReturnType<typeof rt.useCommissionerSettingsResource>
        const SettingsProbe = () => {
            settings = rt.useCommissionerSettingsResource({
                league: commissionerLeague,
                ownerId: ACCOUNT_ID,
                isCommissioner: true,
                refresh: vi.fn(async () => undefined),
                onSaved: vi.fn(),
            })
            return null
        }
        let settingsRenderer!: ReactTestRenderer
        await act(async () => {
            settingsRenderer = create(React.createElement(SettingsProbe))
        })
        await act(async () => {
            await flushAsync()
        })
        await act(async () => { settings.updateField('playoffWeek', '23') })
        await act(async () => { await settings.save() })
        await flushAsync()
        await act(async () => { settingsRenderer.unmount() })

        const paths = requests.map(url => new URL(url).pathname)
        expect(paths).toEqual([
            '/functions/v1/api/trades/legality',
            '/functions/v1/api/profile/web-push/config',
            '/functions/v1/api/draft/rookie-start-warning',
            `/functions/v1/api/trades/${TRADE_ID}/revalue`,
            '/functions/v1/api/trades/estimate',
            '/functions/v1/api/league/playoff-fit',
        ])
        expect(rt.pendingMutations(ACCOUNT_ID).map(item => item.path)).toEqual(['/waivers/claims'])
    })
})
