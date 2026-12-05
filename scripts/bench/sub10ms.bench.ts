import { describe, it, expect, vi } from 'vitest'
import { performance } from 'node:perf_hooks'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import TestRenderer, { act } from 'react-test-renderer'
import {
    overlayLiveScores,
    analyzeDynastyTrade,
    decodeSavedLiveView,
    chooseBestAssignments,
    estimateMatchup,
} from '@pancake/core'
import {
    cachedScreenView,
    saveScreenView,
    invalidateScreenViews,
    clearScreenViews,
    type ScreenScope,
} from '@/lib/cache/screen-cache'
import {
    readPersistentCache,
    writePersistentCache,
    clearPersistentCaches,
} from '@/lib/persistent-cache'
import {
    pendingMutations,
} from '@/lib/cache/mutation-queue'
import { setSessionOwner, clearSessionCaches } from '@/lib/session-cache-registry'
import {
    availabilityPlayerScope,
    playerSearchParamsKey,
} from '@/lib/player-search-state'
import { compareDynastyPlayers } from '@/lib/player-search-sort'
import { buildTradeScreenModel } from '@/lib/trades-screen-model'
import { projectPlayoffs } from '@/lib/playoff-projection'
import {
    formatLeagueDateTime,
    formatLeagueDate,
    formatLeagueClock,
    todayLeague,
} from '@/lib/timezone'
import { chooseAutoSetAssignments } from '@/supabase/functions/_shared/autoSetAssignments'
import { PlayerRow } from '@/components/ui/PlayerRow'
import { tradeCardModel } from '@/components/trades/TradeCard'
import { gamePeriodLabel } from '@/components/MatchupRow'

vi.mock('react-native', async () => ({
    ...(await vi.importActual<Record<string, unknown>>('react-native-web')),
    useWindowDimensions: () => ({ width: 390, height: 844 }),
    Image: 'Image',
}))
vi.mock('expo-router', () => ({
    useRouter: () => ({ push: () => {}, replace: () => {}, back: () => {} }),
    Link: 'Link',
}))

type Metric = {
    category: string
    name: string
    p50Ms: number
    p95Ms: number
    p99Ms: number
    maxMs: number
    iterations: number
    pass: boolean
}

function createMemoryStorage(): Storage {
    const store = new Map<string, string>()
    return {
        get length() {
            return store.size
        },
        clear() {
            store.clear()
        },
        getItem(k: string) {
            return store.has(k) ? store.get(k)! : null
        },
        key(index: number) {
            let i = 0
            for (const k of store.keys()) {
                if (i === index) return k
                i++
            }
            return null
        },
        removeItem(k: string) {
            store.delete(k)
        },
        setItem(k: string, value: string) {
            store.set(k, String(value))
        },
    }
}

function percentile(sorted: number[], p: number): number {
    if (!sorted.length) return 0
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
    return sorted[idx]
}

function measure(category: string, name: string, fn: () => unknown, iterations = 30, warmup = 5, beforeEach?: () => void): Metric {
    for (let i = 0; i < warmup; i++) {
        beforeEach?.()
        fn()
    }
    const samples: number[] = []
    for (let i = 0; i < iterations; i++) {
        beforeEach?.()
        const t0 = performance.now()
        fn()
        samples.push(performance.now() - t0)
    }
    samples.sort((a, b) => a - b)
    const p50Ms = percentile(samples, 50)
    const p95Ms = percentile(samples, 95)
    const p99Ms = percentile(samples, 99)
    const maxMs = samples[samples.length - 1] ?? 0
    return {
        category,
        name,
        p50Ms: Number(p50Ms.toFixed(3)),
        p95Ms: Number(p95Ms.toFixed(3)),
        p99Ms: Number(p99Ms.toFixed(3)),
        maxMs: Number(maxMs.toFixed(3)),
        iterations,
        pass: p95Ms <= 10.0,
    }
}

function makeScreenPayload(seed: number) {
    return {
        context: {
            leagueId: 'league-1',
            memberId: 'member-1',
            seasonId: 'season-1',
            seasonYear: 2027,
            weekNumber: 12,
            today: '2026-12-05',
            version: '100',
            stale: false,
            league: { timezone: 'America/Los_Angeles' },
        },
        players: Array.from({ length: 40 }, (_, i) => ({
            id: `p-${seed}-${i}`,
            display_name: `Player Name ${seed}-${i}`,
            nba_team: ['LAL', 'BOS', 'DEN', 'OKC', 'MIN', 'DAL'][i % 6],
            position: ['PG', 'SG', 'SF', 'PF', 'C'][i % 5],
            eligible_positions: ['PG', 'SG', 'G', 'UTIL'],
            avg_fantasy_points: 22.5 + (i % 25),
            stats: { pts: 18.2, reb: 6.4, ast: 5.1, stl: 1.2, blk: 0.8, tov: 2.1, fg3m: 2.4, min: 32.5 },
        })),
        meta: { seed, ts: 1793818800000 },
    }
}

describe('Pancake Empirical Sub-10ms Benchmark Suite', () => {
    it('measures every category empirically', () => {
        const storage = createMemoryStorage()
        const g = globalThis as unknown as { window?: { localStorage: Storage }; localStorage?: Storage; IS_REACT_ACT_ENVIRONMENT?: boolean }
        g.IS_REACT_ACT_ENVIRONMENT = true
        const prevWindow = g.window
        const prevStorage = g.localStorage
        g.window = { localStorage: storage }
        g.localStorage = storage
        setSessionOwner('account-1')

        const results: Metric[] = []

        const scopes: ScreenScope[] = Array.from({ length: 48 }, (_, i) => ({
            accountId: 'account-1',
            leagueId: 'league-1',
            memberId: 'member-1',
            seasonId: 'season-1',
            screen: (['home', 'roster', 'players', 'player', 'trades', 'league', 'lineup'] as const)[i % 7],
            params: { weekNumber: (i % 18) + 1, date: `2026-12-${String((i % 28) + 1).padStart(2, '0')}`, page: i },
        }))
        const payloads = scopes.map((_, i) => makeScreenPayload(i))

        clearScreenViews()
        for (let i = 0; i < 48; i++) saveScreenView(scopes[i], payloads[i], '100')

        const prebuiltScreenStorage: [string, string][] = Array.from({ length: 48 }, (_, i) => [
            `pancake:screen-view:v1:${JSON.stringify({
                accountId: 'account-1',
                leagueId: 'league-1',
                memberId: 'member-1',
                params: { date: `2026-12-${String((i % 28) + 1).padStart(2, '0')}`, page: i, weekNumber: (i % 18) + 1 },
                screen: scopes[i].screen,
                seasonId: 'season-1',
                ...(scopes[i].screen === 'home' ? { versionClock: 'league' } : {}),
            })}`,
            JSON.stringify({
                schema: 1,
                scope: scopes[i],
                lookupScope: scopes[i],
                value: payloads[i],
                version: '100',
                savedAt: 1793818800000 + i,
                dirty: false,
            }),
        ])
        results.push(measure('1. Storage & Cache', 'screen-cache.restore(48x18KB)', () => {
            return cachedScreenView(scopes[0])
        }, 25, 3, () => {
            clearScreenViews()
            for (let i = 0; i < prebuiltScreenStorage.length; i++) {
                storage.setItem(prebuiltScreenStorage[i][0], prebuiltScreenStorage[i][1])
            }
        }))

        clearScreenViews()
        for (let i = 0; i < 48; i++) saveScreenView(scopes[i], payloads[i], '100')

        results.push(measure('1. Storage & Cache', 'screen-cache.saveScreenView(at cap 48)', () => {
            saveScreenView(
                { accountId: 'account-1', leagueId: 'league-1', memberId: 'member-1', seasonId: 'season-1', screen: 'players', params: { page: 999, limit: 20 } },
                payloads[0],
                '101',
            )
        }, 30, 5))

        results.push(measure('1. Storage & Cache', 'screen-cache.cachedScreenView(50 lookups)', () => {
            let hits = 0
            for (let i = 0; i < 50; i++) {
                if (cachedScreenView(scopes[i % 48])) hits++
            }
            return hits
        }, 30, 5))

        results.push(measure('1. Storage & Cache', 'screen-cache.invalidateScreenViews(48 entries)', () => {
            invalidateScreenViews('league-1')
        }, 15, 3))

        clearPersistentCaches()
        storage.clear()
        for (let i = 0; i < 64; i++) {
            writePersistentCache(`pancake:player-search:q-${i}`, payloads[i % 48])
        }
        results.push(measure('1. Storage & Cache', 'persistent-cache.write+prune(64 entries)', () => {
            writePersistentCache(`pancake:player-search:q-${Math.floor(Math.random() * 100)}`, payloads[0])
        }, 25, 5))

        results.push(measure('1. Storage & Cache', 'persistent-cache.read(100x 18KB payload)', () => {
            let count = 0
            for (let i = 0; i < 100; i++) {
                if (readPersistentCache('pancake:player-search:q-60')) count++
            }
            return count
        }, 20, 3))

        clearSessionCaches(true)
        setSessionOwner('account-1')
        for (let i = 0; i < 20; i++) {
            storage.setItem(`pancake:offline-mutation:v1:account-1:m-${i}`, JSON.stringify({
                id: `m-${i}`,
                accountId: 'account-1',
                leagueId: 'league-1',
                rowIds: [`r-${i}`],
                path: '/rest/v1/rpc/save_lineup',
                body: '{"p_league_id":"league-1"}',
                status: 'pending',
                error: null,
                createdAt: 1793818800000 + i,
                order: i + 1,
            }))
        }
        results.push(measure('1. Storage & Cache', 'mutation-queue.pendingMutations(20 jobs)', () => {
            return pendingMutations('account-1')
        }, 25, 5))

        const savedLiveRaw = {
            wireVersion: 1,
            liveStats: Object.fromEntries(Array.from({ length: 216 }, (_, i) => [
                `p${i}`,
                [20, 7, 6, 1, 1, 2, 3, 7, 15, 3, 4, 2, false, false, 28, false],
            ])),
            liveBasis: Array.from({ length: 6 }, (_, m) => [
                `m${m}`, `t${m * 2}`, `t${m * 2 + 1}`, 120.5, 118.2, false, true,
                Array.from({ length: 36 }, (_, j) => {
                    const idx = m * 36 + j
                    return [`p${idx}`, j < 18 ? 0 : 1, String(1000 + idx), null, `T${Math.floor(idx / 15)}`, `g${Math.floor(idx / 30)}`, 12.5, 1793818000000, j % 18 < 10, false, '2026-12-05']
                }),
            ]),
        }
        results.push(measure('1. Storage & Cache', 'live-codec.decodeSavedLiveView(216 players)', () => {
            return decodeSavedLiveView(savedLiveRaw)
        }, 40, 5))

        const positions = ['PG', 'SG', 'SF', 'PF', 'C']
        const autoPlayers = Array.from({ length: 18 }, (_, i) => ({
            playerId: `p${i}`,
            eligiblePositions: [positions[i % 5], positions[(i + 1) % 5]],
            projected: 20 + i,
            avoidInLineup: i === 17,
            gameTime: `2026-11-04T${20 + (i % 4)}:00:00Z`,
        }))
        const slots = ['PG', 'SG', 'SF', 'PF', 'C', 'G', 'F', 'UTIL', 'UTIL', 'UTIL'] as const
        results.push(measure('2. Compute & Algorithms', 'chooseAutoSetAssignments(7d x 18p x 10s)', () => {
            return Array.from({ length: 7 }, (_, d) =>
                chooseAutoSetAssignments([...slots], autoPlayers, p => (Number(p.playerId.slice(1)) + d) % 3 !== 0),
            )
        }, 40, 5))

        const assignPlayers = Array.from({ length: 18 }, (_, i) => ({
            playerId: `p${i}`,
            eligiblePositions: [positions[i % 5], positions[(i + 1) % 5]],
            projected: 20 + i * 1.5,
            avoidInLineup: i === 17,
            gameTime: `2026-11-04T${20 + (i % 4)}:00:00Z`,
        }))
        results.push(measure('2. Compute & Algorithms', 'chooseBestAssignments(7d x 18p x 10s)', () => {
            let total = 0
            for (let d = 0; d < 7; d++) {
                total += chooseBestAssignments([...slots], assignPlayers, p => (Number(p.playerId.slice(1)) + d) % 3 !== 0).length
            }
            return total
        }, 40, 5))

        const now = 1793818800000
        const scoringSettings = { points: 1, rebounds: 1.2, assists: 1.5, steals: 3, blocks: 3, turnovers: -1, three_pointers_made: 0.5 }
        const liveGames = Array.from({ length: 15 }, (_, i) => ({
            id: `g${i}`,
            nbaId: `g${i}`,
            status: 'InProgress' as const,
            updatedAt: now,
            home: { team: `T${i * 2}`, score: 80, players: [] as [string, ...number[]][] },
            away: { team: `T${i * 2 + 1}`, score: 75, players: [] as [string, ...number[]][] },
        }))
        for (let i = 0; i < 450; i++) {
            liveGames[Math.floor(i / 30)][i % 30 < 15 ? 'home' : 'away'].players.push([String(1000 + i), 20, 7, 6, 1, 1, 2, 3, 7, 15, 3, 4, 2, 28, 0])
        }
        const savedMatchups = Array.from({ length: 6 }, (_, m) => ({
            id: `m${m}`,
            homeMemberId: `t${m * 2}`,
            awayMemberId: `t${m * 2 + 1}`,
            homePoints: 100,
            awayPoints: 100,
            finalized: false,
            ready: true,
            players: Array.from({ length: 36 }, (_, j) => {
                const idx = m * 36 + j
                return {
                    playerId: `p${idx}`,
                    memberId: `t${m * 2 + (j < 18 ? 0 : 1)}`,
                    nbaId: String(1000 + idx),
                    espnId: null,
                    team: `T${Math.floor(idx / 15)}`,
                    gameId: `g${Math.floor(idx / 30)}`,
                    savedPoints: 0,
                    savedAt: now - 1000,
                    starter: j % 18 < 10,
                }
            }),
        }))
        const snapshot = { version: 1 as const, mode: 'public' as const, date: '2026-11-04', capturedAt: now, games: liveGames }
        results.push(measure('2. Compute & Algorithms', 'overlayLiveScores(6m, 216p, 15g, 450l)', () => {
            return overlayLiveScores(savedMatchups, snapshot, scoringSettings, now)
        }, 40, 5))

        const dynastyRosters = Array.from({ length: 12 }, (_, m) => ({
            memberId: `t${m}`,
            limits: { active: 15, ir: 3, taxi: 3 },
            players: Array.from({ length: 18 }, (_, p) => ({ playerId: `p${m * 18 + p}`, tradeValue: 300 + p * 20, location: 'active' as const })),
        }))
        const tradeRoutes = Array.from({ length: 12 }, (_, i) => ({
            fromMemberId: `t${Math.floor(i / 4)}`,
            toMemberId: `t${(Math.floor(i / 4) + 1) % 3}`,
            asset: { kind: 'player' as const, id: `p${Math.floor(i / 4) * 18 + (i % 4)}`, label: `Player ${i}`, tradeValue: 400 + i * 25 },
        }))
        results.push(measure('2. Compute & Algorithms', 'analyzeDynastyTrade(12t, 216p, 12 assets)', () => {
            return analyzeDynastyTrade({ rosters: dynastyRosters }, 'overall', tradeRoutes)
        }, 40, 5))

        const forecastGames = Array.from({ length: 84 }, (_, i) => ({
            gameId: `g-${i}`,
            playerId: `p-${i % 24}`,
            memberId: i < 42 ? 'h' : 'a',
            expectedPoints: 24 + (i % 15),
            variance: 65 + (i % 20),
            completed: false,
            eligible: true,
        }))
        results.push(measure('2. Compute & Algorithms', 'estimateMatchup(84 remaining games)', () => {
            return estimateMatchup(
                [{ memberId: 'h', currentPoints: 412.5 }, { memberId: 'a', currentPoints: 398.0 }],
                forecastGames,
            )
        }, 40, 5))

        const ownedMap = new Map(Array.from({ length: 216 }, (_, i) => [
            `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
            { teamName: `Team ${i % 12}`, memberId: `m-${i % 12}`, isOnIR: false, isOnTaxi: false },
        ]))
        const waiverIds = new Set(Array.from({ length: 30 }, (_, i) => `00000000-0000-4000-9000-${String(i).padStart(12, '0')}`))
        const searchPool = Array.from({ length: 500 }, (_, i) => ({
            id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
            display_name: `Player ${String(500 - i).padStart(3, '0')}`,
            dynasty_rank: i < 250 ? 250 - i : null,
            avg_fantasy_points: 10 + ((i * 7) % 45),
        }))
        results.push(measure('2. Compute & Algorithms', 'playerSearch(scope + key + 500-player sort)', () => {
            const scope = availabilityPlayerScope('free_agents', ownedMap, waiverIds, 'm-0')
            const key = playerSearchParamsKey({
                query: 'ja',
                position: 'ALL',
                selectedTeams: ['LAL', 'BOS', 'OKC'],
                leagueId: 'league-1',
                playingTeams: ['LAL', 'BOS', 'OKC', 'DEN', 'MIN', 'DAL', 'MIA', 'NYK'],
                excludedTeams: [],
                ...scope,
                rookiesOnly: false,
                health: 'all',
                sortBy: 'dynasty',
                sortDir: 'desc',
                seasonYear: 2027,
            })
            const sorted = [...searchPool].sort(compareDynastyPlayers)
            return key.length + sorted.length
        }, 30, 5))

        const sampleTrades = Array.from({ length: 50 }, (_, i) => ({
            id: `tr-${i}`,
            leagueId: 'league-1',
            proposerMemberId: `m-${i % 12}`,
            recipientMemberId: `m-${(i + 1) % 12}`,
            proposerTeamName: `Team ${i % 12}`,
            recipientTeamName: `Team ${(i + 1) % 12}`,
            status: i < 10 ? 'pending' : i < 15 ? 'accepted' : 'completed',
            isMultiTeam: i % 5 === 0,
            myVetoed: false,
            vetoCount: 0,
            vetoesRequired: 4,
            proposedAt: '2026-12-01T12:00:00Z',
            expiresAt: '2026-12-08T12:00:00Z',
            vetoExpiresAt: null,
            notes: null,
            items: [],
            offeredItems: [],
            requestedItems: [],
            routedItems: Array.from({ length: 4 }, (_, k) => ({
                id: `ti-${i}-${k}`,
                kind: 'player',
                fromMemberId: k < 2 ? `m-${i % 12}` : `m-${(i + 1) % 12}`,
                toMemberId: k < 2 ? `m-${(i + 1) % 12}` : `m-${i % 12}`,
                playerId: `p-${i * 4 + k}`,
                displayName: `Player ${i * 4 + k}`,
                nbaTeam: 'LAL',
                position: 'PG',
                eligiblePositions: ['PG', 'SG'],
                yearsExp: 2,
                careerGames: 120,
            })),
            participants: [
                { memberId: `m-${i % 12}`, teamName: `Team ${i % 12}`, acceptedAt: '2026-12-01T12:00:00Z', isInitiator: true },
                { memberId: `m-${(i + 1) % 12}`, teamName: `Team ${(i + 1) % 12}`, acceptedAt: i >= 10 ? '2026-12-02T12:00:00Z' : null, isInitiator: false },
            ],
        })) as any[]
        const blockItems = Array.from({ length: 40 }, (_, i) => ({
            id: `bi-${i}`,
            memberId: `m-${i % 12}`,
            teamName: `Team ${i % 12}`,
            note: 'Looking for picks',
            asset: { kind: 'player', playerId: `p-${i}`, displayName: `Player ${i}`, nbaTeam: 'LAL', position: 'PG' },
        })) as any[]
        const blockRoster = Array.from({ length: 18 }, (_, i) => ({
            id: `rp-${i}`,
            is_on_ir: false,
            is_on_taxi: false,
            players: { id: `p-${i}`, display_name: `Player ${i}`, nba_team: 'LAL', position: 'PG' },
        })) as any[]
        const blockPicks = Array.from({ length: 12 }, (_, i) => ({
            kind: 'pick',
            pickId: `pk-${i}`,
            seasonYear: 2027 + (i % 3),
            round: (i % 2) + 1,
            originalTeamName: `Team ${i}`,
        })) as any[]
        results.push(measure('2. Compute & Algorithms', 'trades.buildTradeScreenModel(50t, 40b, all tabs)', () => {
            const a = buildTradeScreenModel({ tab: 'offers', trades: sampleTrades, blockItems, memberId: 'm-0', picks: blockPicks, tradesLoading: false, blockLoading: false, blockRoster, leagueBlockItems: blockItems })
            const b = buildTradeScreenModel({ tab: 'block', trades: sampleTrades, blockItems, memberId: 'm-0', picks: blockPicks, tradesLoading: false, blockLoading: false, blockRoster, leagueBlockItems: blockItems })
            const c = buildTradeScreenModel({ tab: 'history', trades: sampleTrades, blockItems, memberId: 'm-0', picks: blockPicks, tradesLoading: false, blockLoading: false, blockRoster, leagueBlockItems: blockItems })
            return a.listData.length + b.listData.length + c.listData.length
        }, 40, 5))

        const standings = Array.from({ length: 12 }, (_, i) => ({
            memberId: `m-${i}`,
            teamName: `Team ${i}`,
            wins: 12 - Math.floor(i / 2),
            losses: Math.floor(i / 2),
            ties: 0,
            pointsFor: 1500 - i * 25,
            maxPointsFor: 1700 - i * 20,
            pointsAgainst: 1350 + i * 10,
        }))
        results.push(measure('2. Compute & Algorithms', 'playoffs.projectPlayoffs(12t, 6 entrants)', () => {
            return projectPlayoffs(standings, { playoffEntrants: 6 })
        }, 50, 5))

        results.push(measure('2. Compute & Algorithms', 'timezone.format(500 calls: dt+date+clock+today)', () => {
            let len = 0
            const d = new Date('2026-12-05T20:30:00Z')
            for (let i = 0; i < 125; i++) {
                len += formatLeagueDateTime(d, 'America/Los_Angeles').length
                len += formatLeagueDate('2026-12-05', 'America/Los_Angeles').length
                len += formatLeagueClock(d, 'America/Los_Angeles').length
                len += todayLeague('America/Los_Angeles', d).length
            }
            return len
        }, 25, 5))

        const rowProps = Array.from({ length: 50 }, (_, i) => ({
            playerId: `p-${i}`,
            name: `Player Name ${i}`,
            nbaId: String(200000 + i),
            team: ['LAL', 'BOS', 'OKC', 'DEN', 'MIN'][i % 5],
            positions: ['PG', 'SG'],
            age: 23.4,
            yearsExp: i % 6,
            careerGames: 120 + i * 5,
            injuryStatus: i % 7 === 0 ? 'GTD' : null,
            stats: `${(20 + (i % 15)).toFixed(1)} FP · 24.2 PTS · 6.5 REB · 5.8 AST`,
            showTags: true,
        }))
        results.push(measure('3. Render & UI', 'PlayerRow x 20 (sync SSR mount)', () => {
            const html = renderToStaticMarkup(
                React.createElement(
                    React.Fragment,
                    null,
                    ...rowProps.slice(0, 20).map(p => React.createElement(PlayerRow, { key: p.playerId, ...p })),
                ),
            )
            if (html.length < 1000) throw new Error('Render produced empty HTML')
            return html.length
        }, 25, 5))

        results.push(measure('3. Render & UI', 'PlayerRow x 50 (sync SSR mount)', () => {
            const html = renderToStaticMarkup(
                React.createElement(
                    React.Fragment,
                    null,
                    ...rowProps.map(p => React.createElement(PlayerRow, { key: p.playerId, ...p })),
                ),
            )
            if (html.length < 2500) throw new Error('Render produced empty HTML')
            return html.length
        }, 25, 5))

        if (typeof act === 'function' && process.env.NODE_ENV !== 'production') {
            let liveRenderer: TestRenderer.ReactTestRenderer | undefined
            act(() => {
                liveRenderer = TestRenderer.create(
                    React.createElement(
                        React.Fragment,
                        null,
                        ...rowProps.map(p => React.createElement(PlayerRow, { key: p.playerId, ...p })),
                    ),
                )
            })
            let tick = 0
            results.push(measure('3. Render & UI', 'PlayerRow x 50 (re-render 10 changed rows)', () => {
                tick++
                act(() => {
                    liveRenderer!.update(
                        React.createElement(
                            React.Fragment,
                            null,
                            ...rowProps.map((p, idx) =>
                                React.createElement(PlayerRow, {
                                    key: p.playerId,
                                    ...p,
                                    stats: idx < 10 ? `${(21 + tick * 0.1).toFixed(1)} FP · 25 PTS` : p.stats,
                                }),
                            ),
                        ),
                    )
                })
            }, 20, 3))
            act(() => { liveRenderer?.unmount() })
        }

        results.push(measure('3. Render & UI', 'TradeCard.tradeCardModel x 25 trades', () => {
            let count = 0
            for (let i = 0; i < 25; i++) {
                const m = tradeCardModel({
                    trade: sampleTrades[i],
                    myMemberId: 'm-0',
                    tab: 'offers',
                    timezone: 'America/Los_Angeles',
                })
                if (m.opponentName) count++
            }
            return count
        }, 30, 5))

        results.push(measure('3. Render & UI', 'MatchupRow.gamePeriodLabel x 500', () => {
            let count = 0
            const statuses = ['Q3 04:12', 'Half', 'OT2 01:05', 'Final', '4th Qtr 02:30']
            for (let i = 0; i < 500; i++) {
                if (gamePeriodLabel(statuses[i % 5])) count++
            }
            return count
        }, 40, 5))

        const bigTransferBundle = {
            home: payloads[0],
            roster: payloads[1],
            players: payloads[2],
            trades: sampleTrades.slice(0, 20),
            league: { standings, matchups: savedMatchups },
            lineup: payloads[6],
            player: payloads[3],
        }
        const enc = new TextEncoder()
        results.push(measure('4. Transfer & Wire', '7-screen JSON stringify + UTF8 + parse (~120KB)', () => {
            const raw = JSON.stringify(bigTransferBundle)
            const bytes = enc.encode(raw)
            const parsed = JSON.parse(raw)
            return bytes.byteLength + Object.keys(parsed).length
        }, 30, 5))

        g.window = prevWindow
        g.localStorage = prevStorage

        console.log('\n=== PANCAKE SUB-10MS BENCHMARK REPORT ===')
        let currentCat = ''
        for (const r of results) {
            if (r.category !== currentCat) {
                currentCat = r.category
                console.log(`\n[${currentCat}]`)
            }
            const status = r.pass ? 'PASS (<10ms)' : 'FAIL (>10ms)'
            console.log(`  ${status.padEnd(13)} | p50=${r.p50Ms.toFixed(3).padStart(7)}ms | p95=${r.p95Ms.toFixed(3).padStart(7)}ms | max=${r.maxMs.toFixed(3).padStart(7)}ms | ${r.name}`)
        }
        console.log('\nJSON_RESULTS:' + JSON.stringify(results))
        expect(results.length).toBeGreaterThan(0)
    })
})
