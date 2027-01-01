import { clearSessionCaches } from '@/lib/session-cache-registry'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/supabase', () => ({ supabase: { from: vi.fn(), rpc: vi.fn() } }))

import { supabase } from '@/lib/supabase'
import { fetchSavedPlayerIds, normalizeSavedPlayerIds, readSavedPlayersCache, setPlayerSaved, writeSavedPlayersCache } from '@/lib/saved-players'

function installLocalStorage() {
    const store = new Map<string, string>()
    const localStorageMock = {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => { store.set(key, value) },
        removeItem: (key: string) => { store.delete(key) },
        clear: () => { store.clear() },
        key: (index: number) => Array.from(store.keys())[index] ?? null,
        get length() { return store.size },
    }
    vi.stubGlobal('window', { localStorage: localStorageMock })
    return store
}

describe('saved-players', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        installLocalStorage()
    })

    afterEach(() => {
        vi.unstubAllGlobals()
    })

    it('normalizes player ids by trimming, deduplicating, and sorting', () => {
        expect(normalizeSavedPlayerIds([' p2 ', 'p1', 'p2', '', '   ', 'p3'])).toEqual(['p1', 'p2', 'p3'])
    })

    it('scopes cached saved players by account, league, and member', () => {
        writeSavedPlayersCache('user-1', 'league-1', 'member-1', ['p2', 'p1', 'p2'])
        writeSavedPlayersCache('user-1', 'league-2', 'member-2', ['p9'])

        expect(readSavedPlayersCache('user-1', 'league-1', 'member-1')).toEqual(['p1', 'p2'])
        expect(readSavedPlayersCache('user-1', 'league-2', 'member-2')).toEqual(['p9'])
        expect(readSavedPlayersCache('user-2', 'league-1', 'member-1')).toEqual([])
    })

    it('fetches saved player ids from player_watches', async () => {
        const limitStub = vi.fn().mockResolvedValue({
            data: [{ player_id: 'p-b' }, { player_id: 'p-a' }],
            error: null,
        })
        const orderStub = vi.fn().mockReturnValue({ limit: limitStub })
        const eqMemberStub = vi.fn().mockReturnValue({ order: orderStub })
        const eqLeagueStub = vi.fn().mockReturnValue({ eq: eqMemberStub })
        const selectStub = vi.fn().mockReturnValue({ eq: eqLeagueStub })
        ;(supabase.from as ReturnType<typeof vi.fn>).mockReturnValue({ select: selectStub })

        const ids = await fetchSavedPlayerIds('league-1', 'member-1')

        expect(supabase.from).toHaveBeenCalledWith('player_watches')
        expect(selectStub).toHaveBeenCalledWith('player_id')
        expect(eqLeagueStub).toHaveBeenCalledWith('league_id', 'league-1')
        expect(eqMemberStub).toHaveBeenCalledWith('member_id', 'member-1')
        expect(ids).toEqual(['p-a', 'p-b'])
    })

    it('throws when fetching saved player ids fails', async () => {
        const limitStub = vi.fn().mockResolvedValue({ data: null, error: { message: 'db down' } })
        const orderStub = vi.fn().mockReturnValue({ limit: limitStub })
        const eqMemberStub = vi.fn().mockReturnValue({ order: orderStub })
        const eqLeagueStub = vi.fn().mockReturnValue({ eq: eqMemberStub })
        const selectStub = vi.fn().mockReturnValue({ eq: eqLeagueStub })
        ;(supabase.from as ReturnType<typeof vi.fn>).mockReturnValue({ select: selectStub })

        await expect(fetchSavedPlayerIds('league-1', 'member-1')).rejects.toThrow('db down')
    })

    it('does not treat a missing watch response as a verified empty list', async () => {
        const query = { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), order: vi.fn().mockReturnThis(), limit: vi.fn().mockResolvedValue({ data: null, error: null }) }
        ;(supabase.from as ReturnType<typeof vi.fn>).mockReturnValue(query)
        await expect(fetchSavedPlayerIds('league', 'member')).rejects.toThrow('Could not load saved players.')
    })

    it('rejects an unconfirmed removal instead of treating a null result as false', async () => {
        ;(supabase.rpc as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ data: null, error: null })
        await expect(setPlayerSaved('league', 'player', false)).rejects.toThrow('Could not update saved player.')
    })

    it('persists save and unsave via notif_set_player_watch_atomic', async () => {
        ;(supabase.rpc as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ data: true, error: null })
        ;(supabase.rpc as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ data: false, error: null })

        expect(await setPlayerSaved('league-1', 'p-1', true)).toBe(true)
        expect(supabase.rpc).toHaveBeenNthCalledWith(1, 'notif_set_player_watch_atomic', {
            p_league_id: 'league-1',
            p_player_id: 'p-1',
            p_enabled: true,
        })

        expect(await setPlayerSaved('league-1', 'p-1', false)).toBe(false)
        expect(supabase.rpc).toHaveBeenNthCalledWith(2, 'notif_set_player_watch_atomic', {
            p_league_id: 'league-1',
            p_player_id: 'p-1',
            p_enabled: false,
        })
    })
})

it('drops the membership snapshot in both storage and memory when a session ends', () => {
    const store = installLocalStorage()
    try {
        writeSavedPlayersCache('old', 'league', 'member', ['a'])
        expect(store.size).toBe(1)
        clearSessionCaches()
        expect(store.size).toBe(0)
        expect(readSavedPlayersCache('old', 'league', 'member')).toEqual([])
    } finally {
        vi.unstubAllGlobals()
    }
})
