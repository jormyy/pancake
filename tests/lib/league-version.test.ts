import { beforeEach, expect, it, vi } from 'vitest'

vi.mock('@/lib/shared/api', () => ({ API_URL: 'http://127.0.0.1:59121/functions/v1/api' }))
vi.mock('@/lib/supabase', () => ({ supabase: { auth: { getSession: async () => ({ data: { session: { user: { id: 'account' }, access_token: 'local' } } }) } } }))
let versions: typeof import('@/lib/league-version')
let stream: typeof import('@/lib/league-changes')
let sessions: typeof import('@/lib/session-cache-registry')
const change = (version: string) => ({ version, topic: 'roster', scope: { tables: ['roster_players'] }, created_at: '2026-11-02T00:00:00Z' })
beforeEach(async () => {
    vi.resetModules()
    vi.unstubAllGlobals()
    versions = await import('@/lib/league-version')
    stream = await import('@/lib/league-changes')
    sessions = await import('@/lib/session-cache-registry')
})

it('compares exact bigint counters and rejects unsafe numbers and malformed values', () => {
    expect(versions.compareLeagueVersions('9007199254740993', '9007199254740992')).toBe(1)
    expect(versions.compareLeagueVersions('7', '7')).toBe(0)
    expect(versions.compareLeagueVersions('7', '8')).toBe(-1)
    for (const value of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1, '01', '1e2', '9223372036854775808', null]) {
        expect(() => versions.normalizeLeagueVersion(value)).toThrow()
    }
})

it('deduplicates events across receiver resets and never lowers the applied version', () => {
    const listener = vi.fn()
    const stop = versions.subscribeLeagueVersion('league', listener)
    const receive = stream.leagueChangeReceiver('league', value => stream.notifyLeagueChange('league', value))
    const row = (version: string) => ({ league_id: 'league', topic: 'version', revision: Number(version), details: [change(version)], scopes: null })
    receive(row('9007199254740993'))
    receive(row('9007199254740993'))
    receive.reset()
    receive(row('9007199254740992'))
    receive(row('9007199254740994'))
    expect(listener.mock.calls.map(([value]) => value.version)).toEqual(['9007199254740993', '9007199254740994'])
    expect(versions.applyLeagueVersion('league', { version: '4', changes: [change('4')] }).version).toBe('9007199254740994')
    stop()
    receive(row('9007199254740995'))
    expect(listener).toHaveBeenCalledTimes(2)
})

it('requires complete history when a screen subscribes after the version baseline arrived', () => {
    stream.notifyLeagueChange('league', { topic: 'version', scopes: null, version: '7', changes: [change('7')] })
    stream.setLeagueChangesConnected('league', true)
    const listener = vi.fn()
    const stop = versions.subscribeLeagueVersion('league', listener)
    expect(versions.leagueVersionSnapshot('league').version).toBe('0')
    expect(listener).not.toHaveBeenCalled()
    stop()
    stream.setLeagueChangesConnected('league', false)
    versions.subscribeLeagueVersion('league', listener)
    expect(listener).not.toHaveBeenCalled()
})

it('does not accept malformed changes or changes above their response version', () => {
    for (const value of [
        { version: '3', changes: [change('4')] },
        { version: '3', changes: [change('2'), change('1')] },
        { version: '3', changes: [{ ...change('3'), scope: [] }] },
        { version: '3', changes: null },
    ]) expect(() => versions.applyLeagueVersion('league', value)).toThrow()
    expect(versions.leagueVersionSnapshot('league').version).toBe('0')
    expect(stream.leagueChangeReceiver('league', vi.fn())({ league_id: 'league', topic: 'version', details: [{ ...change('2'), version: 'bad' }] })).toBe(false)
})

it('validates saved Players from their cached cursor after unrelated startup hints', async () => {
    const cache = await import('@/lib/cache/screen-cache')
    const scope = { accountId: 'account', leagueId: 'league', screen: 'players' as const }
    const standings = (version: string) => ({ ...change(version), topic: 'score', scope: { tables: ['standings_current'] } })
    cache.saveScreenView(scope, { players: ['saved'] }, '5')
    stream.notifyLeagueChange('league', { topic: 'version', scopes: null, version: '7', changes: [standings('7')] })
    stream.setLeagueChangesConnected('league', true)
    const stop = cache.subscribeScreenView(scope, () => {})
    expect(cache.cachedScreenView(scope)?.dirty).toBe(false)
    const request = vi.fn(async () => Response.json({ version: '7', changes: Array.from({ length: 7 }, (_, index) => standings(String(index + 1))) }))
    vi.stubGlobal('fetch', request)
    expect(await cache.readScreenView(scope)).toEqual({ players: ['saved'] })
    expect(request).toHaveBeenCalledOnce()
    expect(request.mock.calls[0]).toEqual(expect.arrayContaining([expect.stringContaining('/version?league=league&since=5')]))
    expect(cache.cachedScreenView(scope)?.version).toBe('7')
    stop()
})

it('starts an empty screen cache at the connected baseline without a version request', async () => {
    const cache = await import('@/lib/cache/screen-cache')
    const scope = { accountId: 'account', leagueId: 'league', screen: 'players' as const }
    stream.notifyLeagueChange('league', { topic: 'version', scopes: null, version: '7', changes: [change('7')] })
    stream.setLeagueChangesConnected('league', true)
    const stop = cache.subscribeScreenView(scope, () => {})
    const request = vi.fn(async () => Response.json({ ok: true, view: { players: ['fresh'] } }))
    vi.stubGlobal('fetch', request)
    expect(await cache.readScreenView(scope, { checkVersion: false })).toEqual({ players: ['fresh'] })
    expect(cache.cachedScreenView(scope)?.version).toBe('7')
    expect(await cache.readScreenView(scope)).toEqual({ players: ['fresh'] })
    expect(request).toHaveBeenCalledOnce()
    expect(request.mock.calls[0]).toEqual(expect.arrayContaining([expect.stringContaining('/views/players?')]))
    stop()
})

it('returns the current version when an older HTTP response arrives after realtime', async () => {
    let release!: (response: Response) => void
    const request = vi.fn(() => new Promise<Response>(resolve => { release = resolve }))
    vi.stubGlobal('fetch', request)
    const read = versions.readLeagueVersion('league')
    await vi.waitFor(() => expect(request).toHaveBeenCalledOnce())
    versions.applyLeagueVersion('league', { version: '8', changes: [change('8')] })
    release(Response.json({ version: '7', changes: [change('7')] }))
    const snapshot = await read
    expect(snapshot.version).toBe('8')
    expect(snapshot.reset).toBeUndefined()
    expect(versions.leagueVersionSnapshot('league')).toMatchObject({ version: '8', changes: [expect.objectContaining({ version: '8', topic: 'catchup' })] })
    expect(request.mock.calls[0]).toEqual(expect.arrayContaining([expect.stringContaining('/version?league=league&since=0')]))
})

it('rejects a late HTTP response after an account change and clears previous counters', async () => {
    sessions.setSessionOwner('one')
    let release!: (response: Response) => void
    const request = vi.fn(() => new Promise<Response>(resolve => { release = resolve }))
    vi.stubGlobal('fetch', request)
    versions.applyLeagueVersion('league', { version: '5', changes: [change('5')] })
    const read = versions.readLeagueVersion('league')
    await vi.waitFor(() => expect(request).toHaveBeenCalledOnce())
    sessions.setSessionOwner('two')
    release(Response.json({ version: '9', changes: [change('9')] }))
    await expect(read).rejects.toThrow('account changed')
    expect(versions.leagueVersionSnapshot('league').version).toBe('0')
})

it('rejects unauthorized HTTP replies without changing the cursor', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: 'Forbidden' }, { status: 403 })))
    await expect(versions.readLeagueVersion('league')).rejects.toThrow('Could not read')
    expect(versions.leagueVersionSnapshot('league').version).toBe('0')
})

it('keeps a persisted cursor when the server snapshot is older than since', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ version: '7', changes: [] })))
    expect((await versions.readLeagueVersion('league', '8')).version).toBe('8')
    expect(versions.leagueVersionSnapshot('league').changes[0].topic).toBe('catchup')
})

it('resets a high seeded cursor after consecutive lower authoritative replies and advances again', async () => {
    expect(versions.seedLeagueVersion('league', 25)).toBe('25')
    const replies = ['12', '13', '14']
    const request = vi.fn(async (_input: RequestInfo | URL) => Response.json({ version: replies.shift(), changes: [] }))
    vi.stubGlobal('fetch', request)
    const first = await versions.readLeagueVersion('league', '25')
    expect(first.version).toBe('25')
    expect(first.reset).toBeUndefined()
    expect(versions.leagueVersionSnapshot('league').version).toBe('25')
    const second = await versions.readLeagueVersion('league', '25')
    expect(second).toMatchObject({ version: '13', reset: true })
    expect(second.changes).toEqual([expect.objectContaining({ version: '13', topic: 'catchup', scope: {} })])
    expect(versions.leagueVersionSnapshot('league')).toMatchObject({ version: '13' })
    expect(versions.leagueVersionSnapshot('league').reset).toBeUndefined()
    const third = await versions.readLeagueVersion('league', '13')
    expect(third.version).toBe('14')
    expect(third.reset).toBeUndefined()
    expect(versions.leagueVersionSnapshot('league').version).toBe('14')
    expect(request.mock.calls.map(([input]) => String(input))).toEqual([
        expect.stringContaining('/version?league=league&since=25'),
        expect.stringContaining('/version?league=league&since=25'),
        expect.stringContaining('/version?league=league&since=13'),
    ])
})

it.each(['26', '12'])('ignores a stale pre-reset read that resolves with %s', async staleVersion => {
    expect(versions.seedLeagueVersion('league', 25)).toBe('25')
    versions.applyLeagueVersion('league', { version: '26', changes: [change('26')] })
    expect(versions.leagueVersionSnapshot('league').version).toBe('26')
    const listener = vi.fn()
    const stop = versions.subscribeLeagueVersion('league', listener)
    const pending: ((response: Response) => void)[] = []
    const request = vi.fn(() => new Promise<Response>(resolve => { pending.push(resolve) }))
    vi.stubGlobal('fetch', request)
    try {
        const stale = versions.readLeagueVersion('league', '26')
        await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1))
        const first = versions.readLeagueVersion('league', '26')
        await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2))
        pending[1](Response.json({ version: '12', changes: [] }))
        expect((await first).version).toBe('26')
        const reset = versions.readLeagueVersion('league', '26')
        await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(3))
        pending[2](Response.json({ version: '12', changes: [] }))
        expect(await reset).toMatchObject({ version: '12', reset: true })
        pending[0](Response.json({ version: staleVersion, changes: [] }))
        expect(await stale).toMatchObject({ version: '12' })
        expect(versions.leagueVersionSnapshot('league')).toMatchObject({ version: '12' })
        expect(versions.leagueVersionSnapshot('league').reset).toBeUndefined()
        expect(listener.mock.calls.filter(([snapshot]) => snapshot.reset === true)).toHaveLength(1)
        const advance = versions.readLeagueVersion('league', '12')
        await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(4))
        pending[3](Response.json({ version: '13', changes: [] }))
        expect((await advance).version).toBe('13')
        expect(versions.leagueVersionSnapshot('league').version).toBe('13')
        expect(listener.mock.calls.filter(([snapshot]) => snapshot.reset === true)).toHaveLength(1)
    } finally {
        stop()
    }
})

it('dirties cached scores and roster after an authoritative reset lowers a high seeded cursor', async () => {
    const cache = await import('@/lib/cache/screen-cache')
    const home = { accountId: 'account', leagueId: 'league', memberId: 'member', screen: 'home' as const, params: { date: '2026-11-01' } }
    const roster = { accountId: 'account', leagueId: 'league', memberId: 'member', screen: 'roster' as const }
    const stopHome = cache.subscribeScreenView(home, () => {})
    const stopRoster = cache.subscribeScreenView(roster, () => {})
    try {
        cache.saveScreenView(home, { context: { version: '25' }, matchup: { id: 'mine' }, myPoints: 3 }, '25')
        cache.saveScreenView(roster, { players: ['old'] }, '25')
        expect(versions.seedLeagueVersion('league', 25)).toBe('25')
        expect(cache.cachedScreenView(home)).toMatchObject({ version: '25', dirty: false })
        expect(cache.cachedScreenView(roster)).toMatchObject({ version: '25', dirty: false })
        const replies = ['12', '13']
        const versionRequest = vi.fn(async () => Response.json({ version: replies.shift(), changes: [] }))
        vi.stubGlobal('fetch', versionRequest)
        await versions.readLeagueVersion('league')
        expect(cache.cachedScreenView(home)?.dirty).toBe(false)
        const reset = await versions.readLeagueVersion('league')
        expect(reset.reset).toBe(true)
        expect(cache.cachedScreenView(home)).toMatchObject({ version: '13', dirty: true })
        expect(cache.cachedScreenView(roster)).toMatchObject({ version: '13', dirty: true })
        const viewRequest = vi.fn(async (input: RequestInfo | URL) => {
            const url = String(input)
            if (url.includes('/views/home')) return Response.json({ ok: true, view: { context: { version: '13' }, matchup: { id: 'mine' }, myPoints: 9 } })
            if (url.includes('/views/roster')) return Response.json({ ok: true, view: { players: ['fresh'] } })
            throw new Error(`Unexpected request ${url}`)
        })
        vi.stubGlobal('fetch', viewRequest)
        expect(await cache.readScreenView(home, { checkVersion: false })).toMatchObject({ matchup: { id: 'mine' }, myPoints: 9 })
        expect(cache.cachedScreenView(home)).toMatchObject({ version: '13', dirty: false })
        expect(await cache.readScreenView(roster, { checkVersion: false })).toEqual({ players: ['fresh'] })
        expect(cache.cachedScreenView(roster)).toMatchObject({ version: '13', dirty: false })
        versions.applyLeagueVersion('league', { version: '14', changes: [{ version: '14', topic: 'roster', scope: { topics: ['roster'] }, created_at: '2026-11-02T00:00:00Z' }] })
        expect(cache.cachedScreenView(home)?.dirty).toBe(true)
        expect(cache.cachedScreenView(roster)?.dirty).toBe(true)
        versions.applyLeagueVersion('league', { version: '15', changes: [{ version: '15', topic: 'roster', scope: { topics: ['roster'] }, created_at: '2026-11-02T00:01:00Z' }] })
        expect(versions.leagueVersionSnapshot('league').version).toBe('15')
    } finally {
        stopHome()
        stopRoster()
    }
})

it('delivers a version rollback reset once and keeps same-version caches warm over HTTP checks', async () => {
    const cache = await import('@/lib/cache/screen-cache')
    const home = { accountId: 'account', leagueId: 'league', memberId: 'member', screen: 'home' as const, params: { date: '2026-11-01' } }
    const roster = { accountId: 'account', leagueId: 'league', memberId: 'member', screen: 'roster' as const }
    const stopHome = cache.subscribeScreenView(home, () => {})
    const stopRoster = cache.subscribeScreenView(roster, () => {})
    try {
        cache.saveScreenView(home, { context: { version: '25' }, matchup: { id: 'mine' }, myPoints: 3 }, '25')
        cache.saveScreenView(roster, { players: ['old'] }, '25')
        expect(versions.seedLeagueVersion('league', 25)).toBe('25')
        const replies: { version: string; changes: unknown[] }[] = [
            { version: '12', changes: [] },
            { version: '13', changes: [] },
        ]
        const request = vi.fn(async (input: RequestInfo | URL) => {
            const url = String(input)
            if (url.includes('/version?')) return Response.json(replies.shift() ?? { version: '13', changes: [] })
            if (url.includes('/views/home')) return Response.json({ ok: true, view: { context: { version: '13' }, matchup: { id: 'mine' }, myPoints: 9 } })
            if (url.includes('/views/roster')) return Response.json({ ok: true, view: { players: ['fresh'] } })
            throw new Error(`Unexpected request ${url}`)
        })
        vi.stubGlobal('fetch', request)
        await versions.readLeagueVersion('league')
        const reset = await versions.readLeagueVersion('league')
        expect(reset).toMatchObject({ version: '13', reset: true })
        expect(versions.leagueVersionSnapshot('league')).toMatchObject({ version: '13' })
        expect(versions.leagueVersionSnapshot('league').reset).toBeUndefined()
        expect(cache.cachedScreenView(home)).toMatchObject({ version: '13', dirty: true })
        expect(cache.cachedScreenView(roster)).toMatchObject({ version: '13', dirty: true })
        expect(await cache.readScreenView(home, { checkVersion: false })).toMatchObject({ matchup: { id: 'mine' }, myPoints: 9 })
        expect(await cache.readScreenView(roster, { checkVersion: false })).toEqual({ players: ['fresh'] })
        expect(cache.cachedScreenView(home)).toMatchObject({ version: '13', dirty: false })
        expect(cache.cachedScreenView(roster)).toMatchObject({ version: '13', dirty: false })
        request.mockClear()
        for (let index = 0; index < 3; index++) {
            expect(await cache.readScreenView(home)).toMatchObject({ myPoints: 9 })
            expect(await cache.readScreenView(roster)).toEqual({ players: ['fresh'] })
        }
        expect(request.mock.calls.filter(([input]) => String(input).includes('/views/'))).toEqual([])
        expect(cache.cachedScreenView(home)).toMatchObject({ version: '13', dirty: false })
        expect(cache.cachedScreenView(roster)).toMatchObject({ version: '13', dirty: false })
        replies.push({ version: '14', changes: [{ version: '14', topic: 'roster', scope: { topics: ['roster'] }, created_at: '2026-11-02T00:00:00Z' }] })
        await versions.readLeagueVersion('league')
        expect(cache.cachedScreenView(home)?.dirty).toBe(true)
        expect(cache.cachedScreenView(roster)?.dirty).toBe(true)
    } finally {
        stopHome()
        stopRoster()
    }
})

it('delivers a connected version rollback reset once and leaves same-version siblings clean', async () => {
    const cache = await import('@/lib/cache/screen-cache')
    const home = { accountId: 'account', leagueId: 'league', memberId: 'member', screen: 'home' as const, params: { date: '2026-11-01' } }
    const roster = { accountId: 'account', leagueId: 'league', memberId: 'member', screen: 'roster' as const }
    const stopHome = cache.subscribeScreenView(home, () => {})
    const stopRoster = cache.subscribeScreenView(roster, () => {})
    try {
        cache.saveScreenView(home, { context: { version: '25' }, matchup: { id: 'mine' }, myPoints: 1 }, '25')
        cache.saveScreenView(roster, { players: ['old'] }, '25')
        expect(versions.seedLeagueVersion('league', 25)).toBe('25')
        stream.setLeagueChangesConnected('league', true)
        stream.notifyLeagueChange('league', { topic: 'version', version: '12', changes: [change('12')], scopes: null })
        stream.notifyLeagueChange('league', { topic: 'version', version: '13', changes: [change('13')], scopes: null })
        const replies = ['12', '13']
        const request = vi.fn(async (input: RequestInfo | URL) => {
            const url = String(input)
            if (url.includes('/version?')) { const version = replies.shift(); return Response.json(version ? { version, changes: [] } : { version: '13', changes: [] }) }
            if (url.includes('/views/home')) return Response.json({ ok: true, view: { context: { version: '13' }, matchup: { id: 'mine' }, myPoints: 9 } })
            if (url.includes('/views/roster')) return Response.json({ ok: true, view: { players: ['fresh'] } })
            throw new Error(`Unexpected request ${url}`)
        })
        vi.stubGlobal('fetch', request)
        expect(await cache.readScreenView(home)).toMatchObject({ myPoints: 1 })
        expect(await cache.readScreenView(home)).toMatchObject({ myPoints: 9 })
        expect(await cache.readScreenView(roster)).toEqual({ players: ['fresh'] })
        expect(cache.cachedScreenView(home)).toMatchObject({ version: '13', dirty: false })
        expect(cache.cachedScreenView(roster)).toMatchObject({ version: '13', dirty: false })
        request.mockClear()
        for (let index = 0; index < 3; index++) {
            expect(await cache.readScreenView(home)).toMatchObject({ myPoints: 9 })
            expect(await cache.readScreenView(roster)).toEqual({ players: ['fresh'] })
        }
        expect(request.mock.calls.filter(([input]) => String(input).includes('/views/'))).toEqual([])
        expect(cache.cachedScreenView(home)).toMatchObject({ version: '13', dirty: false })
        expect(cache.cachedScreenView(roster)).toMatchObject({ version: '13', dirty: false })
        stream.notifyLeagueChange('league', { topic: 'version', version: '14', changes: [{ version: '14', topic: 'roster', scope: { topics: ['roster'] }, created_at: '2026-11-02T00:00:00Z' }], scopes: null })
        expect(cache.cachedScreenView(home)?.dirty).toBe(true)
        expect(cache.cachedScreenView(roster)?.dirty).toBe(true)
    } finally {
        stopHome()
        stopRoster()
        stream.setLeagueChangesConnected('league', false)
    }
})

it('resets a high persisted cursor after repeated lower authoritative replies', async () => {
    const replies = ['12', '13']
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ version: replies.shift(), changes: [] })))
    expect((await versions.readLeagueVersion('league', '25')).version).toBe('25')
    const reset = await versions.readLeagueVersion('league', '25')
    expect(reset).toMatchObject({ version: '13', reset: true })
    expect(versions.leagueVersionSnapshot('league').version).toBe('13')
})

it('confirms a reset over HTTP while connected realtime hints stay below a high seeded cursor', async () => {
    const cache = await import('@/lib/cache/screen-cache')
    const home = { accountId: 'account', leagueId: 'league', memberId: 'member', screen: 'home' as const, params: { date: '2026-11-01' } }
    const stop = cache.subscribeScreenView(home, () => {})
    try {
        cache.saveScreenView(home, { context: { version: '25' }, matchup: { id: 'mine' }, myPoints: 1 }, '25')
        expect(versions.seedLeagueVersion('league', 25)).toBe('25')
        expect(versions.leagueVersionSnapshot('league')).toMatchObject({ version: '25', needsVerification: true })
        stream.setLeagueChangesConnected('league', true)
        stream.notifyLeagueChange('league', { topic: 'version', version: '12', changes: [change('12')], scopes: null })
        stream.notifyLeagueChange('league', { topic: 'version', version: '13', changes: [change('13')], scopes: null })
        expect(versions.leagueVersionSnapshot('league').version).toBe('25')
        const replies = ['12', '13']
        const request = vi.fn(async (input: RequestInfo | URL) => {
            const url = String(input)
            if (url.includes('/version?')) return Response.json({ version: replies.shift(), changes: [] })
            if (url.includes('/views/home')) return Response.json({ ok: true, view: { context: { version: '13' }, matchup: { id: 'mine' }, myPoints: 9 } })
            throw new Error(`Unexpected request ${url}`)
        })
        vi.stubGlobal('fetch', request)
        expect(await cache.readScreenView(home)).toMatchObject({ myPoints: 1 })
        expect(replies).toEqual(['13'])
        expect(await cache.readScreenView(home)).toMatchObject({ myPoints: 9 })
        expect(replies).toEqual([])
        expect(request.mock.calls.filter(([input]) => String(input).includes('/version?')).length).toBe(2)
        expect(cache.cachedScreenView(home)).toMatchObject({ version: '13', dirty: false })
        expect(versions.leagueVersionSnapshot('league')).toMatchObject({ version: '13' })
        expect(versions.leagueVersionSnapshot('league').needsVerification).toBeUndefined()
    } finally {
        stop()
        stream.setLeagueChangesConnected('league', false)
    }
})

it('keeps a version reset scoped to one league and clears it on an account change', async () => {
    sessions.setSessionOwner('one')
    const cache = await import('@/lib/cache/screen-cache')
    const homeA = { accountId: 'one', leagueId: 'league-a', memberId: 'member', screen: 'home' as const, params: { date: '2026-11-01' } }
    const homeB = { accountId: 'one', leagueId: 'league-b', memberId: 'member', screen: 'home' as const, params: { date: '2026-11-01' } }
    cache.saveScreenView(homeA, { context: { version: '25' }, matchup: { id: 'a' } }, '25')
    cache.saveScreenView(homeB, { context: { version: '7' }, matchup: { id: 'b' } }, '7')
    const stopA = cache.subscribeScreenView(homeA, () => {})
    const stopB = cache.subscribeScreenView(homeB, () => {})
    expect(versions.seedLeagueVersion('league-a', 25)).toBe('25')
    expect(versions.seedLeagueVersion('league-b', 7)).toBe('7')
    const replies = ['12', '13']
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ version: replies.shift(), changes: [] })))
    try {
        await versions.readLeagueVersion('league-a')
        await versions.readLeagueVersion('league-a')
        expect(versions.leagueVersionSnapshot('league-a')).toMatchObject({ version: '13' })
        expect(versions.leagueVersionSnapshot('league-a').reset).toBeUndefined()
        expect(versions.leagueVersionSnapshot('league-b')).toEqual({ version: '7', changes: [], needsVerification: true })
        expect(cache.cachedScreenView(homeA)).toMatchObject({ version: '13', dirty: true })
        expect(cache.cachedScreenView(homeB)).toMatchObject({ version: '7', dirty: false })
        sessions.setSessionOwner('two')
        expect(versions.leagueVersionSnapshot('league-a').version).toBe('0')
        expect(versions.leagueVersionSnapshot('league-b').version).toBe('0')
        expect(cache.cachedScreenView(homeA)).toBeUndefined()
        expect(cache.cachedScreenView(homeB)).toBeUndefined()
    } finally {
        stopA()
        stopB()
    }
})

it('seeds a league cursor from a saved screen version and never lowers it', () => {
    expect(versions.seedLeagueVersion('league', 7)).toBe('7')
    expect(versions.leagueVersionSnapshot('league')).toEqual({ version: '7', changes: [], needsVerification: true })
    expect(versions.seedLeagueVersion('league', '3')).toBe('7')
    expect(versions.leagueVersionSnapshot('league').version).toBe('7')
    expect(() => versions.seedLeagueVersion('league', '01')).toThrow()
})

it('reuses the cached screen cursor instead of replaying full history', async () => {
    const cache = await import('@/lib/cache/screen-cache')
    const scope = { accountId: 'account', leagueId: 'league', memberId: 'member', screen: 'home' as const, params: { date: '2026-11-01' } }
    cache.saveScreenView(scope, { context: { version: '6' }, matchup: { id: 'mine' } }, '6')
    const request = vi.fn(async (input: RequestInfo | URL) => String(input).includes('/version?')
        ? Response.json({ version: '6', changes: [] })
        : Response.json({ ok: true, view: { context: { version: '6' }, matchup: { id: 'mine' } } }))
    vi.stubGlobal('fetch', request)
    await cache.readScreenView(scope)
    expect(request.mock.calls.some(([input]) => String(input).includes('/version?league=league&since=6'))).toBe(true)
    expect(request.mock.calls.some(([input]) => String(input).includes('since=0'))).toBe(false)
})

it('seeds the league cursor from a fresh home view and reuses it for the next date', async () => {
    const cache = await import('@/lib/cache/screen-cache')
    const date = (value: string) => ({ accountId: 'account', leagueId: 'league', memberId: 'member', screen: 'home' as const, params: { date: value } })
    const request = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        return url.includes('/version?') ? Response.json({ version: '7', changes: [] })
            : Response.json({ ok: true, view: { context: { version: '7' }, matchup: { id: 'mine' }, selectedDate: '2026-11-01' } })
    })
    vi.stubGlobal('fetch', request)
    await cache.readScreenView(date('2026-11-01'))
    expect(versions.leagueVersionSnapshot('league').version).toBe('7')
    request.mockClear()
    await cache.readScreenView(date('2026-11-02'))
    expect(request.mock.calls.some(([input]) => String(input).includes('/version?league=league&since=7'))).toBe(true)
    expect(request.mock.calls.some(([input]) => String(input).includes('since=0'))).toBe(false)
})

it('keeps warm entries isolated across users, leagues and dates without cross-seeding', async () => {
    const cache = await import('@/lib/cache/screen-cache')
    const scope = (accountId: string, leagueId: string, date: string) => ({ accountId, leagueId, memberId: 'member', screen: 'home' as const, params: { date } })
    const mine = scope('account', 'league', '2026-11-01')
    const otherUser = scope('other', 'league', '2026-11-01')
    const otherLeague = scope('account', 'league-b', '2026-11-01')
    const otherDate = scope('account', 'league', '2026-11-02')
    cache.saveScreenView(mine, { matchup: { id: 'mine' } }, '4')
    cache.saveScreenView(otherUser, { matchup: { id: 'other-user' } }, '9')
    cache.saveScreenView(otherLeague, { matchup: { id: 'other-league' } }, '11')
    expect(cache.cachedScreenView(mine)?.value).toEqual({ matchup: { id: 'mine' } })
    expect(cache.cachedScreenView(otherUser)?.value).toEqual({ matchup: { id: 'other-user' } })
    expect(cache.cachedScreenView(otherLeague)?.value).toEqual({ matchup: { id: 'other-league' } })
    expect(cache.cachedScreenView(otherDate)).toBeUndefined()
    expect(versions.leagueVersionSnapshot('league')).toEqual({ version: '0', changes: [] })
    expect(versions.leagueVersionSnapshot('league-b')).toEqual({ version: '0', changes: [] })
})

it('invalidates an older cached view when another view advances the league cursor', async () => {
    const cache = await import('@/lib/cache/screen-cache')
    const roster = { accountId: 'account', leagueId: 'league', memberId: 'member', screen: 'roster' as const }
    const home = { accountId: 'account', leagueId: 'league', memberId: 'member', screen: 'home' as const, params: { date: '2026-11-02' } }
    cache.saveScreenView(roster, { rows: ['v10'] }, '10')
    const request = vi.fn(async (input: RequestInfo | URL) => String(input).includes('/version?')
        ? Response.json({ version: '15', changes: [] })
        : Response.json({ ok: true, view: { context: { version: '15' }, matchup: { id: 'mine' } } }))
    vi.stubGlobal('fetch', request)
    await cache.readScreenView(home, { checkVersion: false })
    expect(versions.leagueVersionSnapshot('league').version).toBe('15')
    expect(cache.cachedScreenView(roster)?.dirty).toBe(true)
    request.mockClear()
    await cache.readScreenView(roster)
    expect(request.mock.calls.some(([input]) => String(input).includes('/views/roster'))).toBe(true)
})

it('requests the warm cursor every cached view already holds', async () => {
    const cache = await import('@/lib/cache/screen-cache')
    const home = { accountId: 'account', leagueId: 'league', memberId: 'member', screen: 'home' as const, params: { date: '2026-11-01' } }
    const roster = { accountId: 'account', leagueId: 'league', memberId: 'member', screen: 'roster' as const }
    cache.saveScreenView(home, { context: { version: '128' }, matchup: { id: 'mine' } }, '128')
    cache.saveScreenView(roster, { rows: [] }, '128')
    const request = vi.fn(async (_input: RequestInfo | URL) => Response.json({ version: '128', changes: [] }))
    vi.stubGlobal('fetch', request)
    await cache.readScreenView(roster)
    expect(request.mock.calls.some(([input]) => String(input).includes('/version?league=league&since=128'))).toBe(true)
    expect(request.mock.calls.some(([input]) => String(input).includes('since=0'))).toBe(false)
})

it('never advances another user or league cursor from a warm read', async () => {
    const cache = await import('@/lib/cache/screen-cache')
    const mine = { accountId: 'account', leagueId: 'league', memberId: 'member', screen: 'roster' as const }
    const otherUser = { accountId: 'other', leagueId: 'league', memberId: 'other', screen: 'home' as const, params: { date: '2026-11-02' } }
    const otherLeague = { accountId: 'account', leagueId: 'league-2', memberId: 'member', screen: 'home' as const, params: { date: '2026-11-02' } }
    cache.saveScreenView(mine, { rows: ['v10'] }, '10')
    const request = vi.fn(async (input: RequestInfo | URL) => String(input).includes('/version?')
        ? Response.json({ version: '15', changes: [] })
        : Response.json({ ok: true, view: { context: { version: '15' }, matchup: { id: 'mine' } } }))
    vi.stubGlobal('fetch', request)
    await cache.readScreenView(otherLeague, { checkVersion: false })
    expect(versions.leagueVersionSnapshot('league-2').version).toBe('15')
    expect(versions.leagueVersionSnapshot('league')).toEqual({ version: '0', changes: [] })
    expect(cache.cachedScreenView(mine)?.dirty).toBe(false)
    expect(cache.cachedScreenView(mine)?.version).toBe('10')
    cache.saveScreenView(otherUser, { context: { version: '15' } }, '15')
    expect(cache.cachedScreenView(otherUser)?.version).toBe('15')
    expect(cache.cachedScreenView(mine)?.version).toBe('10')
    expect(cache.cachedScreenView(mine)?.dirty).toBe(false)
})

it('broadens a missing range instead of treating the last event as a complete change list', () => {
    versions.applyLeagueVersion('league', { version: '1', changes: [change('1')] })
    const snapshot = versions.applyLeagueVersion('league', { version: '4', changes: [change('4')] })
    expect(snapshot.changes).toEqual([{ ...change('4'), topic: 'catchup', scope: {} }])
})

it('keeps the applied counter and live listener when caches clear within one account', () => {
    sessions.setSessionOwner('user')
    const listener = vi.fn()
    versions.subscribeLeagueVersion('league', listener)
    versions.applyLeagueVersion('league', { version: '8', changes: [change('8')] })
    sessions.clearSessionCaches()
    expect(versions.leagueVersionSnapshot('league').version).toBe('8')
    stream.notifyLeagueChange('league', { topic: 'version', scopes: null, version: '7', changes: [change('7')] })
    stream.notifyLeagueChange('league', { topic: 'version', scopes: null, version: '9', changes: [change('9')] })
    expect(listener.mock.calls.at(-1)?.[0].version).toBe('9')
    expect(listener.mock.calls.map(([snapshot]) => snapshot.version)).not.toContain('7')
})
