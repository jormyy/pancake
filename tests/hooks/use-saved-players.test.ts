// @vitest-environment happy-dom
import React from 'react'
import { act, type RenderResult } from '@testing-library/react'
import { renderDetached } from '../helpers/detached-render'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useSavedPlayers, type SavedPlayersState } from '@/hooks/use-saved-players'
import { readSavedPlayersCache, writeSavedPlayersCache } from '@/lib/saved-players'
import { notifyLeagueChange } from '@/lib/league-changes'
import { clearSessionCaches, setSessionOwner } from '@/lib/session-cache-registry'

vi.mock('@/lib/supabase', () => ({ supabase: { from: vi.fn(), rpc: vi.fn() } }))
const api = vi.hoisted(() => ({
    fetchSavedPlayerIds: vi.fn<(leagueId: string, memberId: string) => Promise<string[]>>(),
    setPlayerSaved: vi.fn<(leagueId: string, playerId: string, saved: boolean) => Promise<boolean>>(),
}))
const alert = vi.hoisted(() => vi.fn())
vi.mock('@/lib/alert', () => ({ showAlert: alert }))
vi.mock('@/lib/saved-players', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/lib/saved-players')>()
    return {
        ...actual,
        fetchSavedPlayerIds: api.fetchSavedPlayerIds,
        setPlayerSaved: api.setPlayerSaved,
    }
})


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
let renderer: RenderResult | null = null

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
    // React Compiler kept the generation read at mount, so a replacement account loaded forever.
    it('loads and watches the replacement account when it signs in without a remount', async () => {
        setSessionOwner('u1')
        api.fetchSavedPlayerIds.mockImplementation(async (_leagueId, memberId) => memberId === 'm1' ? ['p-first'] : ['p-second'])
        await act(async () => {
            renderer = renderDetached(React.createElement(Harness, { accountId: 'u1', leagueId: 'l1', memberId: 'm1' }))
        })
        expect(latest.savedIdList).toEqual(['p-first'])
        api.fetchSavedPlayerIds.mockClear()

        await act(async () => {
            setSessionOwner('u2')
            renderer?.rerender(React.createElement(Harness, { accountId: 'u2', leagueId: 'l1', memberId: 'm2' }))
        })
        expect(latest.savedIdList).toEqual(['p-second'])
        expect(latest.loading).toBe(false)
        expect(latest.verified).toBe(true)

        await act(async () => { changed('l1') })
        expect(api.fetchSavedPlayerIds.mock.calls).toEqual([['l1', 'm2'], ['l1', 'm2']])
    })

    it('hydrates from cache and syncs with the server', async () => {
        writeSavedPlayersCache('u1', 'l1', 'm1', ['p-cached'])
        api.fetchSavedPlayerIds.mockResolvedValue(['p-server'])

        await act(async () => {
            renderer = renderDetached(React.createElement(Harness, { accountId: 'u1', leagueId: 'l1', memberId: 'm1', enabled: true, online: true }))
        })

        expect(latest.savedIdList).toEqual(['p-server'])
        expect(latest.savedIds.has('p-server')).toBe(true)
        expect(latest.error).toBeNull()
    })

    it('optimistically saves and unsaves players', async () => {
        await act(async () => {
            renderer = renderDetached(React.createElement(Harness, { accountId: 'u1', leagueId: 'l1', memberId: 'm1', enabled: true, online: true }))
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
            renderer = renderDetached(React.createElement(Harness, { accountId: 'u1', leagueId: 'l1', memberId: 'm1', enabled: true, online: true }))
        })

        await act(async () => { await latest.toggleSave('p-1') })
        expect(latest.savedIdList).toEqual([])
        expect(latest.error).toBe('Network failed')
    })

    it('blocks toggles while offline', async () => {
        await act(async () => {
            renderer = renderDetached(React.createElement(Harness, { accountId: 'u1', leagueId: 'l1', memberId: 'm1', enabled: true, online: false }))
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
            renderer = renderDetached(React.createElement(Harness, { accountId: 'u1', leagueId: 'l1', memberId: 'm1', enabled: true, online: true }))
        })
        expect(latest.savedIdList).toEqual(['p-1'])

        await act(async () => {
            renderer!.rerender(React.createElement(Harness, { accountId: 'u1', leagueId: 'l2', memberId: 'm2', enabled: true, online: true }))
        })
        expect(latest.savedIdList).toEqual(['p-2'])
    })
})

const scope = { accountId: 'user', leagueId: 'league', memberId: 'member' }
const cached = () => readSavedPlayersCache(scope.accountId, scope.leagueId, scope.memberId)
const mount = async () => {
    await act(async () => { renderer = renderDetached(React.createElement(Harness, scope)) })
}

function changed(league = scope.leagueId, table = 'player_watches') {
    notifyLeagueChange(league, {
        topic: 'version', scopes: null, version: '2',
        changes: [{ version: '2', topic: 'batch', scope: { tables: [table] }, created_at: '2026-12-01' }],
    })
}

it('refreshes live watches only for the active league and keeps an unresolved choice over peer updates', async () => {
    await mount()
    const write = Promise.withResolvers<boolean>()
    api.setPlayerSaved.mockReturnValueOnce(write.promise)
    await act(async () => { void latest.toggleSave('local'); changed('other'); changed('league', 'players') })
    expect(api.fetchSavedPlayerIds).toHaveBeenCalledTimes(1)
    api.fetchSavedPlayerIds.mockResolvedValueOnce(['peer'])
    await act(async () => changed())
    expect(api.fetchSavedPlayerIds).toHaveBeenLastCalledWith('league', 'member')
    expect(latest.savedIdList).toEqual(['local', 'peer'])
    expect(cached()).toEqual(['peer'])
    await act(async () => write.resolve(true))
    api.fetchSavedPlayerIds.mockResolvedValueOnce(['local'])
    await act(async () => notifyLeagueChange('league', { topic: 'catchup', scopes: null }))
    expect(latest.savedIdList).toEqual(['local'])
    await act(async () => renderer!.unmount())
    await act(async () => changed())
    expect(api.fetchSavedPlayerIds).toHaveBeenCalledTimes(3)
})

it('coalesces watch hints during a read and discards the late response after logout', async () => {
    const initial = Promise.withResolvers<string[]>()
    const next = Promise.withResolvers<string[]>()
    api.fetchSavedPlayerIds.mockReturnValueOnce(initial.promise).mockReturnValueOnce(next.promise)
    await mount()
    await act(async () => { changed(); changed() })
    expect(api.fetchSavedPlayerIds).toHaveBeenCalledTimes(1)
    await act(async () => initial.resolve(['outdated']))
    expect(api.fetchSavedPlayerIds).toHaveBeenCalledTimes(2)
    expect(latest.verified).toBe(false)
    await act(async () => { clearSessionCaches(); changed(); next.resolve(['private']) })
    expect(api.fetchSavedPlayerIds).toHaveBeenCalledTimes(2)
    expect(cached()).toEqual([])
})

it('keeps bookmarks from another device after adding during the first read and removing that new bookmark', async () => {
    const read = Promise.withResolvers<string[]>()
    api.fetchSavedPlayerIds.mockReturnValueOnce(read.promise)
    await mount()
    await act(async () => { await latest.toggleSave('new') })
    expect(api.setPlayerSaved).toHaveBeenCalledExactlyOnceWith('league', 'new', true)
    await act(async () => read.resolve(['a', 'b']))
    expect(latest.loading).toBe(false)
    expect(cached()).toEqual(['a', 'b', 'new'])
    expect(latest.savedIdList).toEqual(['a', 'b', 'new'])
    await act(async () => { await latest.toggleSave('new') })
    expect(latest.loading).toBe(false)
    expect(latest.savedIdList).toEqual(['a', 'b'])
    expect(cached()).toEqual(['a', 'b'])
})

it.each(['read first', 'write first'])('reconciles independent pending writes with a refresh, %s', async order => {
    api.fetchSavedPlayerIds.mockResolvedValueOnce(['a', 'b', 'c'])
    await mount()
    const read = Promise.withResolvers<string[]>()
    const save = Promise.withResolvers<boolean>()
    const remove = Promise.withResolvers<boolean>()
    api.fetchSavedPlayerIds.mockReturnValueOnce(read.promise)
    api.setPlayerSaved.mockReturnValueOnce(remove.promise).mockReturnValueOnce(save.promise)
    await act(async () => {
        void latest.toggleSave('b')
        void latest.toggleSave('b')
        void latest.toggleSave('d')
        void latest.refresh()
    })
    expect(api.setPlayerSaved).toHaveBeenCalledTimes(2)
    expect(latest.savedIdList).toEqual(['a', 'c', 'd'])
    expect(cached()).toEqual(['a', 'b', 'c'])
    if (order === 'write first') await act(async () => save.resolve(true))
    await act(async () => read.resolve(['a', 'b', 'c', 'e']))
    expect(latest.savedIdList).toEqual(['a', 'c', 'd', 'e'])
    if (order === 'read first') await act(async () => save.resolve(true))
    await act(async () => remove.reject(new Error('Remove failed')))
    expect(latest.error).toBe('Remove failed')
    expect(latest.pendingIds.size).toBe(0)
    expect(latest.savedIdList).toEqual(['a', 'b', 'c', 'd', 'e'])
    expect(cached()).toEqual(latest.savedIdList)
    await act(async () => { await latest.toggleSave('b') })
    expect(latest.error).toBeNull()
    expect(latest.savedIdList).toEqual(['a', 'c', 'd', 'e'])
})

it('carries a pending profile bookmark through Back, including rollback on the new screen', async () => {
    api.fetchSavedPlayerIds.mockResolvedValue(['a'])
    await mount()
    const write = Promise.withResolvers<boolean>()
    api.setPlayerSaved.mockReturnValueOnce(write.promise)
    await act(async () => { void latest.toggleSave('a') })
    await act(async () => renderer?.unmount())
    await mount()
    expect(latest.pendingIds.has('a')).toBe(true)
    expect(latest.savedIdList).toEqual([])
    await act(async () => write.reject(new Error('Not saved')))
    expect(latest.error).toBe('Not saved')
    expect(latest.savedIdList).toEqual(['a'])
    expect(cached()).toEqual(['a'])
})

it('rejects disabled writes and never paints old membership or pending IDs in a new scope', async () => {
    api.fetchSavedPlayerIds.mockResolvedValue(['private'])
    const frames: SavedPlayersState[] = []
    function Observe(props: Parameters<typeof useSavedPlayers>[0]) {
        latest = useSavedPlayers(props)
        frames.push(latest)
        return null
    }
    await act(async () => { renderer = renderDetached(React.createElement(Observe, scope)) })
    const old = Promise.withResolvers<boolean>()
    api.setPlayerSaved.mockReturnValueOnce(old.promise)
    await act(async () => { void latest.toggleSave('another') })
    frames.length = 0
    await act(async () => renderer!.rerender(React.createElement(Observe, { ...scope, accountId: 'next', enabled: false })))
    await act(async () => { await latest.toggleSave('forbidden'); old.resolve(true) })
    expect(frames.every(frame => !frame.savedIds.size && !frame.pendingIds.size)).toBe(true)
    expect(api.setPlayerSaved).toHaveBeenCalledTimes(1)
})

it('never removes a cached bookmark without confirming it, including a superseded read', async () => {
    writeSavedPlayersCache('user', 'league', 'member', ['old'])
    const old = Promise.withResolvers<string[]>()
    api.fetchSavedPlayerIds.mockReturnValueOnce(old.promise).mockResolvedValueOnce(['newer'])
    await mount()
    await act(async () => { await latest.toggleSave('old') })
    expect(api.setPlayerSaved).not.toHaveBeenCalled()
    await act(async () => { await latest.refresh(); old.resolve(['old']) })
    expect(latest.savedIdList).toEqual(['newer'])
    expect(latest.loading).toBe(false)
})

it('says that a player was not saved when the answer comes after leaving', async () => {
    const reply = Promise.withResolvers<boolean>()
    api.setPlayerSaved.mockReturnValueOnce(reply.promise)
    setSessionOwner('u1')
    await act(async () => { renderer = renderDetached(React.createElement(Harness, { accountId: 'u1', leagueId: 'l1', memberId: 'm1' })) })
    await act(async () => { void latest.toggleSave('p1') })
    await act(async () => { renderer?.unmount() })
    renderer = null
    await act(async () => { reply.reject(new Error('The server refused it.')) })
    expect(alert).toHaveBeenCalledExactlyOnceWith('Could not save the player', 'The server refused it.')
})
