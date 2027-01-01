import { cachedScreenView, clearScreenViews, invalidateScreenViews, readScreenView, refreshScreenVersions, revalidateScreenVersion, saveScreenView, screenCacheKey, subscribeScreenView, type ScreenScope } from '@/lib/cache/screen-cache'
import { notifyLeagueChange, setLeagueChangesConnected } from '@/lib/league-changes'
import { serverClockOffset } from '@/lib/server-clock'
import { beforeEach, describe, expect, it, vi } from 'vitest'
const mocks = vi.hoisted(() => ({ owner: 'account', generation: 0, version: '1', changes: [] as { version: string; topic: string; scope: Record<string, unknown>; created_at: string }[], listeners: new Set<(snapshot: { version: string; changes: { version: string; topic: string; scope: Record<string, unknown>; created_at: string }[] }) => void>(), clears: [] as (() => void)[], check: vi.fn(), fetch: vi.fn(), getSession: vi.fn(), stored: { session: null, status: 'missing' } as { session: { access_token: string; expires_at: number; user: { id: string } } | null; status: string } }))
vi.mock('@/lib/shared/api', () => ({ API_URL: 'http://127.0.0.1:59621/functions/v1/api' }))
vi.mock('@/lib/session-cache-registry', () => ({ sessionOwner: () => mocks.owner, sessionGeneration: () => mocks.generation, onSessionCachesCleared: (callback: () => void) => mocks.clears.push(callback) }))
vi.mock('@/lib/supabase', () => ({ supabase: { auth: { getSession: mocks.getSession } }, readStoredAuthState: () => mocks.stored }))
vi.mock('@/lib/league-version', () => ({ compareLeagueVersions: (a: string, b: string) => BigInt(a) > BigInt(b) ? 1 : BigInt(a) < BigInt(b) ? -1 : 0, leagueVersionSnapshot: () => ({ version: mocks.version, changes: mocks.changes }), seedLeagueVersion: (_league: string, version: string) => version, readLeagueVersion: async (_league: string, since?: string) => { mocks.check(since); return { version: mocks.version, changes: mocks.changes } }, subscribeLeagueVersion: (_league: string, listener: (snapshot: { version: string; changes: { version: string; topic: string; scope: Record<string, unknown>; created_at: string }[] }) => void) => { mocks.listeners.add(listener); return () => mocks.listeners.delete(listener) } }))
const scope: ScreenScope = { accountId: 'account', leagueId: 'league', memberId: 'member', seasonId: 'season', screen: 'roster', params: { date: '2026-10-27' } }
const viewCall = (call: unknown[] = mocks.fetch.mock.calls[0]) => {
    const init = call[1] as RequestInit | undefined
    const args = typeof init?.body === 'string' ? JSON.parse(init.body) as { p_league_id: string | null; p_member_id: string | null; p_params: Record<string, unknown> } : { p_league_id: null, p_member_id: null, p_params: {} }
    return { url: String(call[0]), args }
}
function bump(topic: string) {
    mocks.version = String(Number(mocks.version) + 1)
    mocks.changes = [{ version: mocks.version, topic, scope: { topics: [topic] }, created_at: '2026-10-27' }]
    for (const listener of mocks.listeners) listener({ version: mocks.version, changes: mocks.changes })
}
beforeEach(() => {
    setLeagueChangesConnected('league', false)
    clearScreenViews(); mocks.listeners.clear(); mocks.owner = 'account'; mocks.generation = 0; mocks.version = '1'; mocks.changes = []; mocks.check.mockClear(); mocks.fetch.mockReset(); vi.stubGlobal('navigator', { onLine: true }); vi.stubGlobal('fetch', mocks.fetch)
    mocks.stored = { session: null, status: 'missing' }
    mocks.getSession.mockReset().mockImplementation(async () => ({ data: { session: { user: { id: mocks.owner }, access_token: 'local-test' } } }))
    mocks.fetch.mockResolvedValue(new Response(JSON.stringify({ claims: [{ status: 'awarded' }] }), { status: 200 }))
})
describe('versioned screen cache', () => {
    it('shares a dirty view read before connected version checks notify its subscriber again', async () => {
        const selected: ScreenScope = { ...scope, screen: 'lineup' }
        saveScreenView(selected, { rows: ['saved'] }, '1')
        mocks.fetch.mockImplementation(async () => Response.json({ rows: ['fresh'] }))
        const reads: Promise<unknown>[] = []
        let refreshes = 0
        const stop = subscribeScreenView(selected, () => {
            if (cachedScreenView(selected)?.dirty && refreshes < 2) {
                refreshes += 1
                reads.push(readScreenView(selected))
            }
        })
        try {
            setLeagueChangesConnected('league', true)
            notifyLeagueChange('league', { topic: 'version', version: '2', scopes: null, changes: [
                { version: '2', topic: 'lineup', scope: { topics: ['lineup'] }, created_at: '2026-10-30T00:00:00Z' },
            ] })
            bump('lineup')
            await Promise.all(reads)
            expect(mocks.fetch).toHaveBeenCalledOnce()
            expect(cachedScreenView(selected)?.dirty).toBe(false)
        } finally { stop() }
    })
    it('dirties older cached screens when a newer view advances the shared version', async () => {
        const roster: ScreenScope = { ...scope, screen: 'roster' }
        saveScreenView(roster, { rows: ['v10'] }, '10')
        mocks.version = '15'
        const home: ScreenScope = { ...scope, screen: 'home', params: { date: '2026-11-02' } }
        mocks.fetch.mockResolvedValue(Response.json({ context: { version: '15' }, matchup: { id: 'mine' } }))
        await readScreenView(home, { checkVersion: false })
        expect(cachedScreenView(roster)?.dirty).toBe(true)
        expect(cachedScreenView(roster)?.version).toBe('10')
    })
    it('rejects a queued offline read after its account is cleared', async () => {
        saveScreenView(scope, { rows: ['saved'] }, '1')
        vi.stubGlobal('navigator', { onLine: false })
        const task = readScreenView(scope)
        clearScreenViews()
        mocks.generation += 1
        mocks.owner = 'other'
        await expect(task).rejects.toThrow('changed')
        expect(cachedScreenView(scope)).toBeUndefined()
        expect(mocks.fetch).not.toHaveBeenCalled()
    })
    it('answers a forced Players read from after it was asked for, not with the read under way', async () => {
        const players: ScreenScope = { ...scope, screen: 'players' }
        const before = Promise.withResolvers<Response>()
        mocks.fetch.mockReturnValueOnce(before.promise).mockResolvedValue(Response.json({ players: ['after'] }))
        const first = readScreenView(players)
        await vi.waitFor(() => expect(mocks.fetch).toHaveBeenCalledOnce())
        const forced = readScreenView(players, { force: true })
        before.resolve(Response.json({ players: ['before'] }))
        expect(await forced).toEqual({ players: ['after'] })
        expect(await first).toEqual({ players: ['after'] })
        expect(mocks.fetch).toHaveBeenCalledTimes(2)
    })
    it('expires stale connected authority and shares the resulting HTTP proof', async () => {
        const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000_000)
        try {
            saveScreenView(scope, { rows: ['saved'] }, '1')
            setLeagueChangesConnected('league', true)
            notifyLeagueChange('league', { topic: 'version', version: '1', changes: [], scopes: null })
            await readScreenView(scope)
            expect(mocks.check).not.toHaveBeenCalled()
            clock.mockReturnValue(1_031_000)
            await readScreenView(scope)
            expect(mocks.check).toHaveBeenCalledOnce()
            await readScreenView(scope)
            expect(mocks.check).toHaveBeenCalledOnce()
            expect(mocks.fetch).not.toHaveBeenCalled()
        } finally { clock.mockRestore() }
    })
    it('keeps the version carried by a refreshed Home response after a missing hint', async () => {
        const selected: ScreenScope = { ...scope, screen: 'home' }
        mocks.fetch.mockResolvedValue(Response.json({ context: { version: '2' }, rows: ['new'] }))
        await readScreenView(selected, { force: true, checkVersion: false })
        expect(cachedScreenView(selected)?.version).toBe('2')
        mocks.version = '2'; mocks.changes = [{ version: '2', topic: 'score', scope: {}, created_at: '' }]
        await readScreenView(selected)
        expect(mocks.fetch).toHaveBeenCalledOnce()
    })
    it('checks HTTP when its applied counter is behind a hint with no version subscriber', async () => {
        saveScreenView(scope, { rows: ['saved'] }, '1')
        setLeagueChangesConnected('league', true)
        notifyLeagueChange('league', { topic: 'version', version: '2', changes: [], scopes: null })
        await readScreenView(scope)
        expect(mocks.check).toHaveBeenCalledOnce()
    })
    it('uses connected version hints for cached reads and checks again after disconnect', async () => {
        saveScreenView(scope, { rows: ['saved'] }, '1')
        setLeagueChangesConnected('league', true)
        await readScreenView(scope)
        expect(mocks.check).toHaveBeenCalledOnce()
        notifyLeagueChange('league', { topic: 'version', version: '1', changes: [], scopes: null })
        await readScreenView(scope)
        expect(mocks.check).toHaveBeenCalledOnce()
        expect(mocks.fetch).not.toHaveBeenCalled()
        setLeagueChangesConnected('league', false)
        await readScreenView(scope)
        expect(mocks.check).toHaveBeenCalledTimes(2)
    })
    it('keeps mutation checks and reloads changed screens while version hints are connected', async () => {
        saveScreenView(scope, { rows: ['saved'] }, '1')
        setLeagueChangesConnected('league', true)
        notifyLeagueChange('league', { topic: 'version', version: '1', changes: [], scopes: null })
        await refreshScreenVersions('league')
        expect(mocks.check).toHaveBeenCalledOnce()
        const stop = subscribeScreenView(scope, () => {})
        bump('roster')
        await readScreenView(scope)
        expect(mocks.check).toHaveBeenCalledOnce()
        expect(mocks.fetch).toHaveBeenCalledOnce()
        stop()
    })
    it('normalizes parameter order and isolates every private key dimension', () => {
        expect(screenCacheKey({ ...scope, params: { a: 1, b: 2 } })).toBe(screenCacheKey({ ...scope, params: { b: 2, a: 1 } }))
        for (const change of [{ accountId: 'other' }, { leagueId: 'other' }, { memberId: 'other' }, { seasonId: 'other' }, { screen: 'players' as const }, { params: { date: 'tomorrow' } }]) expect(screenCacheKey({ ...scope, ...change })).not.toBe(screenCacheKey(scope))
    })
    it('coalesces one cold view without a version pre-check, then checks a cached read', async () => {
        const [first, second] = await Promise.all([readScreenView(scope), readScreenView(scope)])
        expect(first).toBe(second); expect(mocks.fetch).toHaveBeenCalledTimes(1); expect(mocks.check).not.toHaveBeenCalled()
        await readScreenView(scope)
        expect(mocks.fetch).toHaveBeenCalledTimes(1); expect(mocks.check).toHaveBeenCalledTimes(1)
    })
    it('starts a cold screen request immediately without waiting for the change stream', async () => {
        vi.stubGlobal('window', { WebSocket: class {} })
        const { setLeagueChangesConnected } = await import('@/lib/league-changes')
        const selected = { ...scope, leagueId: 'baseline-league' }
        try {
            const task = readScreenView(selected, { checkVersion: false })
            await new Promise(resolve => setImmediate(resolve))
            expect(mocks.fetch).toHaveBeenCalledOnce()
            await task
            expect(mocks.check).not.toHaveBeenCalled()
        } finally {
            setLeagueChangesConnected(selected.leagueId, false)
            vi.stubGlobal('window', undefined)
        }
    })
    it('reads cold Home before realtime joins and keeps its published version', async () => {
        vi.stubGlobal('window', { WebSocket: class {} })
        const selected: ScreenScope = { ...scope, leagueId: 'home-baseline-league', screen: 'home' }
        const view = { context: { version: '2' }, rows: ['fresh'] }
        mocks.version = '0'
        mocks.fetch.mockResolvedValue(Response.json(view))
        const task = readScreenView(selected, { checkVersion: false })
        try {
            await new Promise(resolve => setImmediate(resolve))
            expect(mocks.fetch).toHaveBeenCalledOnce()
            expect(await task).toEqual(view)
            expect(cachedScreenView(selected)).toMatchObject({ version: '2', dirty: false })
            expect(mocks.check).not.toHaveBeenCalled()
        } finally {
            setLeagueChangesConnected(selected.leagueId!, true)
            notifyLeagueChange(selected.leagueId!, { topic: 'catchup', scopes: null })
            await task
            setLeagueChangesConnected(selected.leagueId!, false)
            vi.stubGlobal('window', undefined)
        }
    })
    it('rereads cold Home when a newer hint arrives before its response', async () => {
        vi.stubGlobal('window', { WebSocket: class {} })
        const selected: ScreenScope = { ...scope, screen: 'home' }
        const fresh = { context: { version: '2' }, rows: ['fresh'] }
        let finish!: (response: Response) => void
        mocks.fetch.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
            .mockImplementation(async () => Response.json(fresh))
        const stop = subscribeScreenView(selected, () => {})
        try {
            const task = readScreenView(selected, { checkVersion: false })
            await new Promise(resolve => setImmediate(resolve))
            expect(mocks.fetch).toHaveBeenCalledOnce()
            bump('lineup')
            finish(Response.json({ context: { version: '1' }, rows: ['old'] }))
            expect(await task).toEqual(fresh)
            expect(mocks.fetch).toHaveBeenCalledTimes(2)
            expect(cachedScreenView(selected)).toMatchObject({ version: '2', dirty: false, value: fresh })
        } finally { stop(); vi.stubGlobal('window', undefined) }
    })
    // Opening Home while the read after a saved lineup was on its way checked the version, was told of that same change
    // again, and read Home a second time.
    it.each([
        ['keeps the first reply when the version reported meanwhile is the one it began from', 1],
        ['reads again when a later version is reported meanwhile', 2],
    ])('%s', async (_name, reads) => {
        const selected: ScreenScope = { ...scope, screen: 'home' }
        saveScreenView(selected, { context: { version: '1' }, rows: ['before the change'] }, '1')
        const stop = subscribeScreenView(selected, () => {})
        try {
            bump('lineup')
            let finish!: (response: Response) => void
            mocks.fetch.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
                .mockImplementation(async () => Response.json({ context: { version: '3' }, rows: ['second reply'] }))
            const task = readScreenView(selected, { checkVersion: false })
            await vi.waitFor(() => expect(mocks.fetch).toHaveBeenCalledOnce())
            if (reads === 2) bump('lineup')
            else await revalidateScreenVersion(selected)
            finish(Response.json({ context: { version: '2' }, rows: ['first reply'] }))
            expect(await task).toMatchObject({ rows: [reads === 2 ? 'second reply' : 'first reply'] })
            expect(mocks.fetch).toHaveBeenCalledTimes(reads)
            expect(cachedScreenView(selected)?.dirty).toBe(false)
        } finally { stop() }
    })
    it('invalidates published Home for a newer late baseline but keeps a matching baseline clean', async () => {
        vi.stubGlobal('window', { WebSocket: class {} })
        const selected: ScreenScope = { ...scope, screen: 'home' }
        const published = { context: { version: '2' }, rows: ['published'] }
        const listener = vi.fn()
        const stop = subscribeScreenView(selected, listener)
        mocks.version = '0'
        mocks.fetch.mockImplementation(async () => Response.json(published))
        try {
            expect(await readScreenView(selected, { checkVersion: false })).toEqual(published)
            bump('lineup')
            bump('lineup')
            expect(cachedScreenView(selected)).toMatchObject({ version: '2', dirty: false })
            expect(mocks.fetch).toHaveBeenCalledOnce()
            listener.mockClear()
            bump('lineup')
            expect(listener).toHaveBeenCalledOnce()
            expect(cachedScreenView(selected)).toMatchObject({ version: '2', dirty: true })
            const fresh = { context: { version: '3' }, rows: ['fresh'] }
            mocks.fetch.mockImplementation(async () => Response.json(fresh))
            expect(await readScreenView(selected, { checkVersion: false })).toEqual(fresh)
            expect(mocks.fetch).toHaveBeenCalledTimes(2)
            expect(cachedScreenView(selected)).toMatchObject({ version: '3', dirty: false, value: fresh })
        } finally { stop(); vi.stubGlobal('window', undefined) }
    })
    it('rejects cold Home after the account clears while its response is pending', async () => {
        vi.stubGlobal('window', { WebSocket: class {} })
        const selected: ScreenScope = { ...scope, screen: 'home' }
        let finish!: (response: Response) => void
        mocks.fetch.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
        try {
            const task = readScreenView(selected, { checkVersion: false })
            await new Promise(resolve => setImmediate(resolve))
            expect(mocks.fetch).toHaveBeenCalledOnce()
            clearScreenViews()
            mocks.generation += 1
            mocks.owner = 'other'
            finish(Response.json({ context: { version: '1' }, rows: ['private'] }))
            await expect(task).rejects.toThrow('changed')
            expect(cachedScreenView(selected)).toBeUndefined()
        } finally { vi.stubGlobal('window', undefined) }
    })
    it('keeps an unrelated screen and refetches an awarded claim within one bump', async () => {
        saveScreenView(scope, { claims: [{ status: 'pending' }] }, '1')
        const stop = subscribeScreenView(scope, () => {})
        bump('announcement'); await readScreenView(scope)
        expect(mocks.fetch).not.toHaveBeenCalled()
        bump('claims')
        expect(await readScreenView(scope)).toEqual({ claims: [{ status: 'awarded' }] })
        expect(mocks.fetch).toHaveBeenCalledTimes(1); stop()
    })
    // The roster, trades, trade block, trade details and activity views carry each pick's real slot once the league
    // sets its draft order, which changes only draft rows; the projected-pick label must switch without a reload.
    it('refetches every cached view that lists picks when the draft order changes', async () => {
        const screens = ['roster', 'trades', 'trade-block', 'trade-details', 'activity'] as const
        const scopes = screens.map(screen => ({ ...scope, screen }) satisfies ScreenScope)
        for (const selected of scopes) saveScreenView(selected, { picks: [{ projectedSlot: 3, draftSlot: null }] }, '1')
        const stops = scopes.map(selected => subscribeScreenView(selected, () => {}))
        try {
            bump('draft')
            mocks.fetch.mockImplementation(async () => Response.json({ picks: [{ projectedSlot: 3, draftSlot: 1 }] }))
            for (const selected of scopes) expect(await readScreenView(selected)).toEqual({ picks: [{ projectedSlot: 3, draftSlot: 1 }] })
            expect(mocks.fetch).toHaveBeenCalledTimes(screens.length)
        } finally { for (const stop of stops) stop() }
    })
    it('refetches accepted trades and treats missing version ranges as catchup', async () => {
        const trades: ScreenScope = { ...scope, screen: 'trades' }
        saveScreenView(trades, { trades: [{ status: 'pending' }] }, '1')
        mocks.version = '3'; mocks.changes = [{ version: '3', topic: 'announcement', scope: {}, created_at: '' }]
        await readScreenView(trades); expect(mocks.fetch).toHaveBeenCalledTimes(1)
        mocks.version = '4'; mocks.changes = [{ version: '4', topic: 'trade', scope: {}, created_at: '' }]
        mocks.fetch.mockResolvedValue(new Response(JSON.stringify({ trades: [{ status: 'accepted' }] })))
        expect(await readScreenView(trades)).toEqual({ trades: [{ status: 'accepted' }] })
    })
    it('keeps saved content readable offline and makes no requests', async () => {
        saveScreenView(scope, { rows: ['saved'] }, '1'); vi.stubGlobal('navigator', { onLine: false })
        expect(await readScreenView(scope)).toEqual({ rows: ['saved'] }); expect(mocks.check).not.toHaveBeenCalled(); expect(mocks.fetch).not.toHaveBeenCalled()
    })
    it('retains content after a failed refresh without marking it fresh', async () => {
        saveScreenView(scope, { rows: ['saved'] }, '1'); invalidateScreenViews('league'); mocks.fetch.mockRejectedValue(new Error('failed'))
        await expect(readScreenView(scope)).rejects.toThrow('failed'); expect(cachedScreenView(scope)).toMatchObject({ value: { rows: ['saved'] }, dirty: true })
    })
    it('rejects responses after account changes and league cache clearing', async () => {
        let finish!: (value: Response) => void
        mocks.fetch.mockImplementation(() => new Promise(resolve => { finish = resolve }))
        const task = readScreenView(scope)
        await vi.waitFor(() => expect(mocks.fetch).toHaveBeenCalled())
        clearScreenViews(); mocks.generation += 1; mocks.owner = 'other'; finish(new Response(JSON.stringify({ private: true })))
        await expect(task).rejects.toThrow('changed'); expect(cachedScreenView(scope)).toBeUndefined()
    })
    it('rereads when a write arrives during a cold view read', async () => {
        let finish!: (value: Response) => void
        mocks.fetch.mockImplementationOnce(() => new Promise(resolve => { finish = resolve })).mockResolvedValue(new Response(JSON.stringify({ state: 'accepted' })))
        const stop = subscribeScreenView(scope, () => {})
        const task = readScreenView(scope)
        await vi.waitFor(() => expect(mocks.fetch).toHaveBeenCalledTimes(1)); bump('trade'); finish(new Response(JSON.stringify({ state: 'old' })))
        expect(await task).toEqual({ state: 'accepted' }); expect(mocks.fetch).toHaveBeenCalledTimes(2); stop()
    })
    it('bounds persisted entries and total bytes', () => {
        for (let index = 0; index < 60; index += 1) saveScreenView({ ...scope, params: { index } }, { text: 'x'.repeat(100_000) }, '1')
        const saved = Array.from({ length: 60 }, (_, index) => cachedScreenView({ ...scope, params: { index } })).filter(Boolean)
        expect(saved.length).toBeLessThanOrEqual(41); expect(saved.at(-1)?.value).toBeDefined()
    })
})

it('keeps the published schedule version when the first push baseline has not arrived', async () => {
    const scheduleScope: ScreenScope = { ...scope, screen: 'league-schedule' }
    mocks.version = '0'
    const value = { context: { version: '7' }, schedule: [{ weekNumber: 1 }] }
    mocks.fetch.mockResolvedValue(new Response(JSON.stringify(value)))
    expect(await readScreenView(scheduleScope, { checkVersion: false })).toEqual(value)
    expect(cachedScreenView(scheduleScope)?.version).toBe('7')
    mocks.version = '7'
    expect(await readScreenView(scheduleScope)).toEqual(value)
    expect(mocks.fetch).toHaveBeenCalledOnce()
})


describe('forecast-only home reads', () => {
    const selected: ScreenScope = { ...scope, screen: 'home' }
    const saved = { context: { leagueId: 'league', seasonId: 'season', version: '1' }, matchup: { id: 'matchup', myPoints: 42 }, selectedDate: '2026-10-27', myLineup: { starters: ['player'] }, forecast: { stale: true } }
    function forecast() {
        mocks.version = '2'
        mocks.changes = [{ version: '2', topic: 'forecast', scope: { topics: ['forecast'], tables: ['matchup_forecasts'], forecastMatchupIds: ['matchup'] }, created_at: '' }]
    }
    it('reads only forecast facts and preserves the saved scores and lineup', async () => {
        saveScreenView(selected, saved, '1')
        forecast()
        mocks.fetch.mockResolvedValue(Response.json({ section: 'forecast', context: { leagueId: 'league', seasonId: 'season', version: '2' }, matchup: { id: 'matchup' }, forecast: { stale: false } }))
        expect(await readScreenView(selected)).toEqual({ ...saved, context: { ...saved.context, version: '2' }, forecast: { stale: false } })
        expect(viewCall().args.p_params).toMatchObject({ section: 'forecast', matchupId: 'matchup' })
    })
    it.each(['newer-version', 'wrong-matchup', 'full-invalidation'])('falls back to a full authorized read for %s', async cause => {
        saveScreenView(selected, saved, '1')
        forecast()
        if (cause === 'full-invalidation') invalidateScreenViews('league')
        const patch = { section: 'forecast', context: { leagueId: 'league', seasonId: 'season', version: cause === 'newer-version' ? '3' : '2' }, matchup: { id: cause === 'wrong-matchup' ? 'other' : 'matchup' }, forecast: { stale: false } }
        const full = { ...saved, context: { ...saved.context, version: '3' }, matchup: { ...saved.matchup, myPoints: 99 } }
        mocks.fetch.mockImplementation(async (_url: string, init: RequestInit) => Response.json((JSON.parse(String(init.body)).p_params as { section?: string }).section ? patch : full))
        expect(await readScreenView(selected)).toEqual(full)
        expect(viewCall(mocks.fetch.mock.lastCall!).args.p_params.section).toBeUndefined()
    })
    // A forecast or score reply from a later version went onto the lineup saved before that version's change,
    // which Home then kept as current.
    it.each(['forecast', 'score'])('reads the whole of Home when another day\'s reply shows the league moved on after a %s change', async topic => {
        saveScreenView(selected, saved, '1')
        const stop = subscribeScreenView(selected, () => {})
        try {
            mocks.version = '2'
            mocks.changes = [{ version: '2', topic, scope: { topics: [topic], tables: [topic === 'score' ? 'matchups' : 'matchup_forecasts'] }, created_at: '' }]
            for (const listener of mocks.listeners) listener({ version: mocks.version, changes: mocks.changes })
            mocks.version = '3'
            mocks.changes = []
            const context = { ...saved.context, version: '3' }
            const fields = { matchup: { id: 'matchup', myPoints: 42 }, selectedDate: '2026-10-27', weekDays: [], leagueMatchups: [], todaysGames: [], liveStats: {}, startedTeams: [], teamMatchups: {}, liveBasis: [] }
            const full = { ...saved, context, myLineup: { starters: ['moved up'] } }
            mocks.fetch.mockImplementation(async (_url: string, init: RequestInit) => {
                const { section } = JSON.parse(String(init.body)).p_params as { section?: string }
                return Response.json(section === 'forecast' ? { section, context, matchup: saved.matchup, forecast: { stale: false } }
                    : section === 'scores' ? { section, context, ...fields, forecastStale: false } : full)
            })
            await readScreenView({ ...selected, params: { date: '2026-10-28' } }, { checkVersion: false })
            expect(await readScreenView(selected, { checkVersion: false })).toEqual(full)
            expect(cachedScreenView(selected)).toMatchObject({ version: '3', dirty: false, value: full })
        } finally { stop() }
    })
})


it('patches official scores and game locks without replacing a saved lineup or forecast', async () => {
    const selected: ScreenScope = { ...scope, screen: 'home' }
    const saved = { context: { leagueId: 'league', seasonId: 'season', version: '1' }, selectedDate: '2026-10-27',
        matchup: { id: 'matchup', myPoints: 42 }, myLineup: { starters: ['locked-player'] }, liveGames: [{ status: 'InProgress' }], forecast: { stale: false, teams: ['forecast'] } }
    saveScreenView(selected, saved, '1')
    mocks.version = '2'
    mocks.changes = [{ version: '2', topic: 'game', scope: { topics: ['game','stat'], tables: ['nba_games','player_game_stats'] }, created_at: '' }]
    const fields = { matchup: { id: 'matchup', myPoints: 99 }, selectedDate: '2026-10-27', weekDays: [], leagueMatchups: [],
        todaysGames: [{ status: 'Final' }], liveStats: {}, startedTeams: ['BOS'], teamMatchups: {}, liveBasis: [], liveGames: [] }
    mocks.fetch.mockResolvedValue(Response.json({ section: 'scores', context: { ...saved.context, version: '2' }, ...fields, forecastStale: true }))
    expect(await readScreenView(selected)).toEqual({ ...saved, ...fields, context: { ...saved.context, version: '2' }, forecast: { ...saved.forecast, stale: true } })
    expect(viewCall().args.p_params.section).toBe('scores')
})


it('keeps old Home content offline and revalidates its obsolete publication counter online', async () => {
    const selected: ScreenScope = { ...scope, screen: 'home' }
    const key = screenCacheKey(selected)
    const parts = JSON.parse(key.slice('pancake:screen-view:v1:'.length))
    delete parts.versionClock
    const legacyKey = 'pancake:screen-view:v1:' + JSON.stringify(parts)
    const values = new Map([[legacyKey, JSON.stringify({ schema: 1, scope: selected, version: '900', savedAt: Date.now(), value: { old: true }, dirty: false })]])
    const localStorage = { get length() { return values.size }, key: (index: number) => [...values.keys()][index],
        getItem: (name: string) => values.get(name) ?? null, removeItem: (name: string) => values.delete(name), setItem: (name: string, value: string) => values.set(name, value) }
    vi.stubGlobal('window', { localStorage })
    try {
        expect(cachedScreenView(selected)).toMatchObject({ value: { old: true }, version: '0', dirty: true })
        vi.stubGlobal('navigator', { onLine: false })
        expect(await readScreenView(selected)).toEqual({ old: true })
        expect(mocks.fetch).not.toHaveBeenCalled()
        vi.stubGlobal('navigator', { onLine: true })
        mocks.fetch.mockResolvedValue(Response.json({ fresh: true }))
        expect(await readScreenView(selected)).toEqual({ fresh: true })
        expect(mocks.fetch).toHaveBeenCalledOnce()
        expect(values.has(legacyKey)).toBe(false)
    } finally { vi.stubGlobal('window', undefined) }
})

it('keeps a newer Home entry when legacy and current cache keys coexist', () => {
    const selected: ScreenScope = { ...scope, screen: 'home' }
    const key = screenCacheKey(selected)
    const parts = JSON.parse(key.slice('pancake:screen-view:v1:'.length))
    delete parts.versionClock
    const legacyKey = 'pancake:screen-view:v1:' + JSON.stringify(parts)
    const entry = (schema: number, version: string, savedAt: number, value: unknown) => JSON.stringify({ schema, scope: selected, version, savedAt, value, dirty: false })
    const fresh = entry(2, '3', 2, { fresh: true })
    const values = new Map([[legacyKey, entry(1, '900', 1, { old: true })], [key, fresh]])
    const localStorage = { get length() { return values.size }, key: (index: number) => [...values.keys()][index],
        getItem: (name: string) => values.get(name) ?? null, removeItem: (name: string) => values.delete(name), setItem: (name: string, value: string) => values.set(name, value) }
    vi.stubGlobal('window', { localStorage })
    try {
        expect(cachedScreenView(selected)).toMatchObject({ value: { fresh: true }, version: '3', dirty: false })
        expect(values.get(key)).toBe(fresh)
    } finally { vi.stubGlobal('window', undefined) }
})

it('reads a multi-week total after a change to its earlier week', async () => {
    const selected: ScreenScope = { ...scope, screen: 'home' }
    const saved = { context: { leagueId: 'league', seasonId: 'season', version: '1', weekNumber: 2 }, selectedDate: '2026-10-27',
        matchup: { id: 'matchup', myPoints: 42, roundStartWeek: 1, roundEndWeek: 2 }, myLineup: { starters: ['saved'] }, forecast: null }
    saveScreenView(selected, saved, '1')
    mocks.version = '2'
    mocks.changes = [{ version: '2', topic: 'score', scope: { topics: ['score'], tables: ['matchups'], hints: [{ topic: 'score', scopes: [{ season_id: 'season', week: 1 }] }] }, created_at: '' }]
    const fields = { matchup: { ...saved.matchup, myPoints: 99 }, selectedDate: saved.selectedDate, weekDays: [], leagueMatchups: [],
        todaysGames: [], liveStats: {}, startedTeams: [], teamMatchups: {}, liveBasis: [] }
    mocks.fetch.mockResolvedValue(Response.json({ section: 'scores', context: { ...saved.context, version: '2' }, ...fields, forecastStale: null }))
    expect(await readScreenView(selected)).toMatchObject({ ...fields, myLineup: saved.myLineup })
    expect(mocks.fetch).toHaveBeenCalledOnce()
})

const localStore = (values: Map<string, string>) => ({ get length() { return values.size }, key: (index: number) => [...values.keys()][index],
    getItem: (name: string) => values.get(name) ?? null, removeItem: (name: string) => values.delete(name), setItem: (name: string, value: string) => values.set(name, value) })

it.each(['season', null])('serves repeated single-entry hits from memory without hiding siblings (season: %s)', seasonId => {
    const selected = { ...scope, seasonId }
    const sibling: ScreenScope = { ...scope, screen: 'league' }
    const values = new Map<string, string>()
    const localStorage = localStore(values)
    vi.stubGlobal('window', { localStorage })
    try {
        saveScreenView(selected, { context: { seasonId: 'season' }, rows: ['first'] }, '7')
        saveScreenView(sibling, { rows: ['second'] }, '7')
        const saved = [...values]
        clearScreenViews()
        for (const [key, raw] of saved) values.set(key, raw)
        const read = vi.spyOn(localStorage, 'getItem')
        const scan = vi.spyOn(localStorage, 'key')
        const length = vi.spyOn(localStorage, 'length', 'get')
        const first = cachedScreenView(selected)
        expect(first?.value).toMatchObject({ rows: ['first'] })
        expect(first?.scope.seasonId).toBe('season')
        expect(read).toHaveBeenCalledOnce()
        expect(scan).not.toHaveBeenCalled()
        read.mockClear(); scan.mockClear(); length.mockClear()
        for (let index = 0; index < 100; index++) expect(cachedScreenView(selected)).toBe(first)
        expect(read).not.toHaveBeenCalled()
        expect(scan).not.toHaveBeenCalled()
        expect(length).not.toHaveBeenCalled()
        invalidateScreenViews('league')
        expect(first?.dirty).toBe(true)
        expect(JSON.parse(values.get(screenCacheKey(sibling))!).dirty).toBe(true)
        expect(cachedScreenView(sibling)).toMatchObject({ dirty: true, value: { rows: ['second'] } })
        clearScreenViews()
        expect(cachedScreenView(selected)).toBeUndefined()
    } finally { vi.stubGlobal('window', undefined) }
})

it('migrates a legacy season lookup without removing a subsequently saved explicit season', () => {
    const lookup = { ...scope, seasonId: null }
    const legacy = JSON.stringify({ schema: 1, scope, lookupScope: lookup, version: '900', savedAt: 1, value: { rows: ['legacy'] }, dirty: false })
    const values = new Map([[screenCacheKey(scope), legacy]])
    vi.stubGlobal('window', { localStorage: localStore(values) })
    try {
        expect(cachedScreenView(lookup)).toMatchObject({ value: { rows: ['legacy'] }, dirty: true })
        saveScreenView(scope, { rows: ['explicit'] }, '7')
        saveScreenView(lookup, { rows: ['current'], context: { seasonId: 'season' } }, '7')
        const saved = [...values]
        clearScreenViews()
        for (const [key, raw] of saved) values.set(key, raw)
        expect(cachedScreenView(lookup)?.value).toMatchObject({ rows: ['current'] })
        expect(cachedScreenView(scope)?.value).toEqual({ rows: ['explicit'] })
    } finally { vi.stubGlobal('window', undefined) }
})

it('invalidates a new on-disk sibling after a complete restore and a hot hit', () => {
    const sibling: ScreenScope = { ...scope, screen: 'league' }
    const values = new Map<string, string>()
    const localStorage = localStore(values)
    vi.stubGlobal('window', { localStorage })
    try {
        saveScreenView(scope, { rows: ['first'] }, '7')
        invalidateScreenViews('league', () => false)
        const length = vi.spyOn(localStorage, 'length', 'get')
        values.set(screenCacheKey(sibling), JSON.stringify({ ...cachedScreenView(scope), scope: sibling, lookupScope: sibling }))
        expect(cachedScreenView(scope)?.dirty).toBe(false)
        expect(length).not.toHaveBeenCalled()
        invalidateScreenViews('league')
        expect(JSON.parse(values.get(screenCacheKey(sibling))!).dirty).toBe(true)
    } finally { vi.stubGlobal('window', undefined) }
})

it('retains mixed-clock screens offline but never checks a restored or untouched refresh counter as a league version', async () => {
    const sibling: ScreenScope = { ...scope, screen: 'league' }
    const legacy = (selected: ScreenScope) => JSON.stringify({ schema: 1, scope: selected, version: '900', savedAt: 1, dirty: false, value: { context: { version: 900 } } })
    const values = new Map([[screenCacheKey(scope), legacy(scope)], [screenCacheKey(sibling), legacy(sibling)]])
    vi.stubGlobal('window', { localStorage: localStore(values) })
    try {
        vi.stubGlobal('navigator', { onLine: false })
        expect(await readScreenView(scope)).toEqual({ context: { version: 900 } })
        expect(cachedScreenView(scope)).toMatchObject({ version: '0', dirty: true })
        expect(mocks.fetch).not.toHaveBeenCalled()
        vi.stubGlobal('navigator', { onLine: true })
        mocks.version = '0'
        mocks.fetch.mockResolvedValue(Response.json({ context: { version: 901 }, rows: ['updated'] }))
        expect(await readScreenView(scope)).toMatchObject({ rows: ['updated'] })
        expect(mocks.check).toHaveBeenCalledWith('0')
        expect(cachedScreenView(scope)).toMatchObject({ version: '0', dirty: false })
        expect(cachedScreenView(sibling)).toMatchObject({ version: '0', dirty: true })
    } finally { vi.stubGlobal('window', undefined) }
})

it('dirties an unrestored entry by its envelope version instead of a nested payload version', async () => {
    const stale: ScreenScope = { ...scope, screen: 'roster' }
    const staleKey = screenCacheKey(stale)
    const values = new Map([[staleKey, JSON.stringify({ schema: 2, scope: stale, version: '5', savedAt: Date.now(), value: { context: { version: '99' }, version: 99 }, dirty: false })]])
    vi.stubGlobal('window', { localStorage: localStore(values) })
    try {
        mocks.version = '10'
        mocks.fetch.mockResolvedValue(Response.json({ rows: ['fresh'] }))
        await readScreenView({ ...scope, screen: 'home' }, { checkVersion: false })
        expect(JSON.parse(values.get(staleKey)!)).toMatchObject({ version: '5', dirty: true })
        expect(values.get(staleKey)!.endsWith(',"dirty":true}')).toBe(true)
        expect(cachedScreenView(stale)).toMatchObject({ version: '5', dirty: true })
    } finally { vi.stubGlobal('window', undefined) }
})

it('dirties an unrestored saveScreenView entry whose nested value carries a newer version', async () => {
    const stale: ScreenScope = { ...scope, screen: 'roster' }
    const staleKey = screenCacheKey(stale)
    const values = new Map<string, string>()
    vi.stubGlobal('window', { localStorage: localStore(values) })
    try {
        saveScreenView(stale, { context: { version: '99' }, version: 99 }, '5')
        const raw = values.get(staleKey)!
        clearScreenViews()
        values.set(staleKey, raw)
        mocks.version = '10'
        mocks.fetch.mockResolvedValue(Response.json({ rows: ['fresh'] }))
        await readScreenView({ ...scope, screen: 'home' }, { checkVersion: false })
        expect(JSON.parse(values.get(staleKey)!)).toMatchObject({ version: '5', dirty: true })
    } finally { vi.stubGlobal('window', undefined) }
})

it('starts the version cursor from the envelope version instead of a nested payload version', async () => {
    const stale: ScreenScope = { ...scope, screen: 'roster' }
    const staleKey = screenCacheKey(stale)
    const values = new Map([[staleKey, JSON.stringify({ schema: 2, scope: stale, version: '5', savedAt: Date.now(), value: { context: { version: '99' }, version: 99 }, dirty: false })]])
    vi.stubGlobal('window', { localStorage: localStore(values) })
    try {
        mocks.version = '0'
        mocks.fetch.mockResolvedValue(Response.json({ rows: ['fresh'] }))
        await readScreenView(stale)
        expect(mocks.check).toHaveBeenCalledWith('5')
    } finally { vi.stubGlobal('window', undefined) }
})

it('rejects a scores patch for a different cached date and converges on a full read', async () => {
    const selected: ScreenScope = { ...scope, screen: 'home' }
    const saved = { context: { leagueId: 'league', seasonId: 'season', version: '1' }, selectedDate: '2026-10-27',
        matchup: { id: 'matchup', myPoints: 42 }, myLineup: { starters: ['saved'] }, forecast: null }
    saveScreenView(selected, saved, '1')
    mocks.version = '2'
    mocks.changes = [{ version: '2', topic: 'game', scope: { topics: ['game'], tables: ['nba_games'] }, created_at: '' }]
    const fields = { matchup: { id: 'matchup', myPoints: 42 }, selectedDate: '2026-10-28', weekDays: [], leagueMatchups: [],
        todaysGames: [], liveStats: {}, startedTeams: [], teamMatchups: {}, liveBasis: [] }
    const patch = { section: 'scores', context: { ...saved.context, version: '2' }, ...fields, forecastStale: null }
    const full = { ...saved, ...fields, context: { ...saved.context, version: '2' } }
    mocks.fetch.mockImplementation(async (_url: string, init: RequestInit) => Response.json((JSON.parse(String(init.body)).p_params as { section?: string }).section ? patch : full))
    expect(await readScreenView(selected)).toEqual(full)
    expect(viewCall().args.p_params.section).toBe('scores')
    expect(viewCall(mocks.fetch.mock.lastCall!).args.p_params.section).toBeUndefined()
})

it('restores a lower official score over a saved optimistic total', async () => {
    const selected: ScreenScope = { ...scope, screen: 'home' }
    const saved = { context: { leagueId: 'league', seasonId: 'season', version: '1' }, selectedDate: '2026-10-27',
        matchup: { id: 'matchup', myPoints: 42 }, myLineup: { starters: ['saved'] }, forecast: null }
    saveScreenView(selected, saved, '1')
    mocks.version = '2'
    mocks.changes = [{ version: '2', topic: 'score', scope: { topics: ['score'], tables: ['matchups'] }, created_at: '' }]
    const fields = { matchup: { id: 'matchup', myPoints: 30 }, selectedDate: '2026-10-27', weekDays: [], leagueMatchups: [],
        todaysGames: [], liveStats: {}, startedTeams: [], teamMatchups: {}, liveBasis: [] }
    mocks.fetch.mockResolvedValue(Response.json({ section: 'scores', context: { ...saved.context, version: '2' }, ...fields, forecastStale: null }))
    expect(await readScreenView(selected)).toEqual({ ...saved, ...fields, context: { ...saved.context, version: '2' } })
    expect(mocks.fetch).toHaveBeenCalledOnce()
    expect(viewCall().args.p_params.section).toBe('scores')
})

describe('direct PostgREST views', () => {
    it('reads a cold screen through its view RPC without a version pre-check', async () => {
        mocks.version = '0'
        mocks.stored = { session: { access_token: 'stored-token', expires_at: Math.floor(Date.now() / 1000) + 3_600, user: { id: 'account' } }, status: 'valid' }
        mocks.fetch.mockResolvedValue(Response.json({ context: { version: '4' }, rows: ['fresh'] }))
        expect(await readScreenView(scope)).toEqual({ context: { version: '4' }, rows: ['fresh'] })
        const call = viewCall()
        expect(call.url).toBe('http://127.0.0.1:54321/rest/v1/rpc/view_roster')
        expect(call.args).toEqual({ p_league_id: 'league', p_member_id: 'member', p_params: { date: '2026-10-27' } })
        expect(new Headers((mocks.fetch.mock.calls[0][1] as RequestInit).headers).get('Authorization')).toBe('Bearer stored-token')
        expect(mocks.getSession).not.toHaveBeenCalled()
        expect(mocks.check).not.toHaveBeenCalled()
        expect(cachedScreenView(scope)?.version).toBe('0')
    })

    it('sets the server clock from the Date header of a view response', async () => {
        // The rookie pick clock counts down on this; a phone 75 seconds fast had shown 0:00 with 55 seconds left.
        const phone = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-06-25T19:01:15.000Z'))
        try {
            mocks.fetch.mockResolvedValue(Response.json({ context: { version: '1' }, rows: ['fresh'] }, { headers: { Date: 'Thu, 25 Jun 2026 19:00:00 GMT' } }))
            await readScreenView(scope, { checkVersion: false })
            expect(serverClockOffset()).toBeGreaterThanOrEqual(-75_000)
            expect(serverClockOffset()).toBeLessThanOrEqual(-73_000)
        } finally { phone.mockRestore() }
    })

    it('falls back to the session lock when the stored token is near expiry', async () => {
        mocks.stored = { session: { access_token: 'stale-token', expires_at: Math.floor(Date.now() / 1000) + 30, user: { id: 'account' } }, status: 'valid' }
        await readScreenView(scope)
        expect(mocks.getSession).toHaveBeenCalledOnce()
        expect(new Headers((mocks.fetch.mock.calls[0][1] as RequestInit).headers).get('Authorization')).toBe('Bearer local-test')
    })

    it('reduces repeated game-night Home payloads without reusing changed stats or another day’s data', async () => {
        const matchupId = 'A1B2C3D4-0000-4000-8000-000000000000'
        const selected: ScreenScope = { ...scope, screen: 'home', params: { matchupId } }
        const matchup = { id: matchupId.toLowerCase() }
        const player = '47fe2815-eba0-4643-b703-b910693ad805'
        const liveStats = { [player]: [12, 3, 4, 1, 0, 2, 2, 4, 10, 2, 2, 1, false, false, 20, false] }
        const todaysGames = [{ nba_game_id: '0022600001', status: 'InProgress', liveFeed: { players: [player], onCourt: [player] } }]
        const homeTags = { liveStats: 'first-line', todaysGames: 'first-slate' }
        const opening = { wireVersion: 1, context: { version: '1' }, matchup, liveStats, todaysGames, homeTags }
        mocks.fetch.mockResolvedValueOnce(Response.json(opening))
        const initial = await readScreenView<{ todaysGames: typeof todaysGames }>(selected, { checkVersion: false })
        expect(initial).toMatchObject({ matchup, liveStats: { [player]: { points: 12 } }, todaysGames })
        expect(initial).not.toHaveProperty('homeTags')
        const call = viewCall()
        expect(call.url).toBe('http://127.0.0.1:54321/rest/v1/rpc/view_home')
        expect(call.args.p_params).toEqual({ matchupId, compact: true, homeTags: {} })

        initial.todaysGames[0].liveFeed.onCourt.length = 0
        const changed = { ...opening, context: { version: '2' }, homeTags: { ...homeTags, liveStats: 'next-line' },
            liveStats: { [player]: [15, 3, 4, 1, 0, 2, 3, 5, 11, 2, 2, 1, false, false, 21, false] } }
        mocks.fetch.mockResolvedValueOnce(Response.json({ ...changed, todaysGames: undefined }))
        const updated = await readScreenView(selected, { force: true })
        expect(viewCall(mocks.fetch.mock.calls[1]).args.p_params.homeTags).toEqual(homeTags)
        expect(updated).toMatchObject({ context: { version: '2' }, liveStats: { [player]: { points: 15, minutesPlayed: 21 } }, todaysGames })

        mocks.fetch.mockResolvedValueOnce(Response.json({ ...changed, todaysGames: undefined, liveStats: undefined }))
        expect(await readScreenView(selected, { force: true })).toEqual(updated)
        expect(viewCall(mocks.fetch.mock.calls[2]).args.p_params.homeTags).toEqual(changed.homeTags)
        mocks.fetch.mockResolvedValueOnce(Response.json({ matchup, context: { version: '2' }, todaysGames: [] }))
        await readScreenView({ ...selected, params: { matchupId, date: '2026-10-28' } }, { force: true })
        expect(viewCall(mocks.fetch.mock.calls[3]).args.p_params.homeTags).toEqual({})

        const omitted = { ...changed, todaysGames: undefined, liveStats: undefined }
        mocks.fetch.mockResolvedValueOnce(Response.json({ ...omitted, homeTags }))
        await expect(readScreenView(selected, { force: true })).rejects.toThrow('Missing Home data')
        expect(cachedScreenView(selected)?.value).toEqual(updated)
        saveScreenView(selected, JSON.parse(JSON.stringify(updated)), '2')
        mocks.fetch.mockResolvedValueOnce(Response.json(changed))
        expect(await readScreenView(selected, { force: true })).toEqual(updated)
        expect(viewCall(mocks.fetch.mock.lastCall!).args.p_params.homeTags).toEqual({})
    })

    it('rejects a Home response for another matchup this week', async () => {
        const selected: ScreenScope = { ...scope, screen: 'home', params: { matchupId: 'a1b2c3d4-0000-4000-8000-000000000000' } }
        mocks.fetch.mockResolvedValue(Response.json({ context: { version: '1' }, matchup: { id: 'ffffffff-0000-4000-8000-000000000000' } }))
        await expect(readScreenView(selected, { checkVersion: false })).rejects.toThrow('This matchup is not available this week.')
    })

    it('keeps the Edge estimate path only for an items quote', async () => {
        const estimate: ScreenScope = { ...scope, screen: 'trade-analysis', params: { items: [{ playerId: 'p' }] } }
        mocks.fetch.mockResolvedValue(Response.json({ ok: true, view: { quote: { value: 1 } } }))
        expect(await readScreenView(estimate, { checkVersion: false })).toEqual({ quote: { value: 1 } })
        const call = viewCall()
        const url = new URL(call.url)
        expect(`${url.origin}${url.pathname}`).toBe('http://127.0.0.1:54321/functions/v1/api/views/trade-analysis')
        expect(JSON.parse(url.searchParams.get('params')!)).toEqual({ items: [{ playerId: 'p' }] })
        mocks.fetch.mockClear()
        const analysis: ScreenScope = { ...scope, screen: 'trade-analysis', params: { tradeId: 'trade', items: [{ playerId: 'p' }] } }
        mocks.fetch.mockResolvedValue(Response.json({ context: { version: '1' }, analysis: {} }))
        await readScreenView(analysis, { checkVersion: false })
        expect(viewCall().url).toBe('http://127.0.0.1:54321/rest/v1/rpc/view_trade_analysis')
    })

    // A lost connection cut a background read short; its empty view then opened blank, also after a reload.
    it('keeps the saved screen when a reply is cut off, and reads again instead of opening it empty', async () => {
        const cutOff = () => new Response(new ReadableStream({
            start(body) { body.enqueue(new TextEncoder().encode('{"rows":["fre')); body.error(new TypeError('network error')) },
        }))
        mocks.fetch.mockImplementationOnce(async () => cutOff())
        await expect(readScreenView(scope)).rejects.toThrow('Could not load this screen.')
        expect(cachedScreenView(scope)).toBeUndefined()
        saveScreenView(scope, { rows: ['saved'] }, '1'); invalidateScreenViews('league')
        mocks.fetch.mockImplementationOnce(async () => cutOff())
        await expect(readScreenView(scope)).rejects.toThrow('Could not load this screen.')
        expect(cachedScreenView(scope)).toMatchObject({ value: { rows: ['saved'] }, dirty: true })
        mocks.fetch.mockResolvedValue(Response.json({ rows: ['fresh'] }))
        expect(await readScreenView(scope)).toEqual({ rows: ['fresh'] })
    })

    it('surfaces the PostgREST error message', async () => {
        mocks.fetch.mockResolvedValue(new Response(JSON.stringify({ code: '42501', message: 'This screen is not available.' }), { status: 403 }))
        await expect(readScreenView(scope, { checkVersion: false })).rejects.toThrow('This screen is not available.')
    })
})
