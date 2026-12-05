import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useSavedPlayers, type SavedPlayersState } from '@/hooks/use-saved-players'
import { writeSavedPlayersCache } from '@/lib/saved-players'

vi.mock('react-native', () => ({ Platform: { OS: 'web' } }))
vi.mock('@/lib/supabase', () => ({ supabase: { from: vi.fn(), rpc: vi.fn() } }))
const api = vi.hoisted(() => ({
    fetchSavedPlayerIds: vi.fn<() => Promise<string[]>>(),
    setPlayerSaved: vi.fn<(leagueId: string, playerId: string, saved: boolean) => Promise<boolean>>(),
}))
vi.mock('@/lib/saved-players', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/lib/saved-players')>()
    return {
        ...actual,
        fetchSavedPlayerIds: api.fetchSavedPlayerIds,
        setPlayerSaved: api.setPlayerSaved,
    }
})

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function installLocalStorage() {
    const store = new Map<string, string>()
    vi.stubGlobal('window', {
        localStorage: {
            getItem: (key: string) => store.get(key) ?? null,
            setItem: (key: string, value: string) => { store.set(key, value) },
            removeItem: (key: string) => { store.delete(key) },
            clear: () => { store.clear() },
            key: (index: number) => Array.from(store.keys())[index] ?? null,
            get length() { return store.size },
        },
    })
}

let latest: SavedPlayersState
let renderer: ReactTestRenderer | null = null

function Harness(props: Parameters<typeof useSavedPlayers>[0]) {
    latest = useSavedPlayers(props)
    return null
}

beforeEach(() => {
    vi.clearAllMocks()
    installLocalStorage()
    api.fetchSavedPlayerIds.mockResolvedValue([])
    api.setPlayerSaved.mockImplementation(async (_leagueId, _playerId, saved) => saved)
})

afterEach(async () => {
    if (renderer) await act(async () => { renderer?.unmount() })
    renderer = null
    vi.unstubAllGlobals()
})

describe('useSavedPlayers', () => {
    it('hydrates from cache and syncs with the server', async () => {
        writeSavedPlayersCache('u1', 'l1', 'm1', ['p-cached'])
        api.fetchSavedPlayerIds.mockResolvedValue(['p-server'])

        await act(async () => {
            renderer = create(React.createElement(Harness, { accountId: 'u1', leagueId: 'l1', memberId: 'm1', enabled: true, online: true }))
        })

        expect(latest.savedIdList).toEqual(['p-server'])
        expect(latest.savedIds.has('p-server')).toBe(true)
        expect(latest.error).toBeNull()
    })

    it('optimistically saves and unsaves players', async () => {
        await act(async () => {
            renderer = create(React.createElement(Harness, { accountId: 'u1', leagueId: 'l1', memberId: 'm1', enabled: true, online: true }))
        })

        await act(async () => { await latest.toggleSave('p-1') })
        expect(latest.savedIdList).toEqual(['p-1'])
        expect(api.setPlayerSaved).toHaveBeenCalledWith('l1', 'p-1', true)

        await act(async () => { await latest.toggleSave('p-1') })
        expect(latest.savedIdList).toEqual([])
        expect(api.setPlayerSaved).toHaveBeenCalledWith('l1', 'p-1', false)
    })

    it('rolls back optimistic toggle and sets error when persistence fails', async () => {
        api.setPlayerSaved.mockRejectedValueOnce(new Error('Network failed'))

        await act(async () => {
            renderer = create(React.createElement(Harness, { accountId: 'u1', leagueId: 'l1', memberId: 'm1', enabled: true, online: true }))
        })

        await act(async () => { await latest.toggleSave('p-1') })
        expect(latest.savedIdList).toEqual([])
        expect(latest.error).toBe('Network failed')
    })

    it('blocks toggles while offline', async () => {
        await act(async () => {
            renderer = create(React.createElement(Harness, { accountId: 'u1', leagueId: 'l1', memberId: 'm1', enabled: true, online: false }))
        })

        await act(async () => { await latest.toggleSave('p-1') })
        expect(latest.savedIdList).toEqual([])
        expect(api.setPlayerSaved).not.toHaveBeenCalled()
        expect(latest.error).toBe('Reconnect to update saved players.')
    })

    it('isolates saved lists across leagues', async () => {
        writeSavedPlayersCache('u1', 'l1', 'm1', ['p-1'])
        writeSavedPlayersCache('u1', 'l2', 'm2', ['p-2'])
        api.fetchSavedPlayerIds.mockResolvedValueOnce(['p-1']).mockResolvedValueOnce(['p-2'])

        await act(async () => {
            renderer = create(React.createElement(Harness, { accountId: 'u1', leagueId: 'l1', memberId: 'm1', enabled: true, online: true }))
        })
        expect(latest.savedIdList).toEqual(['p-1'])

        await act(async () => {
            renderer!.update(React.createElement(Harness, { accountId: 'u1', leagueId: 'l2', memberId: 'm2', enabled: true, online: true }))
        })
        expect(latest.savedIdList).toEqual(['p-2'])
    })
})
