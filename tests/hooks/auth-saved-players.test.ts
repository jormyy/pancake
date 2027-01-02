// @vitest-environment happy-dom
import { createElement } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { authStorageKey, readStoredAuth } from '@/lib/auth-session'
import { readPersistentCache, writePersistentCache } from '@/lib/persistent-cache'
import { sessionOwner, setSessionOwner } from '@/lib/session-cache-registry'
import { authSession, fixtureProject, inspectFixtureSession } from '../helpers/auth-session'
import { AuthProvider } from '@/hooks/use-auth'

vi.mock('@/lib/supabase', () => ({
    readStoredAuthState: () => readStoredAuth(localStorage, fixtureProject),
    inspectAuthSession: inspectFixtureSession,
    supabaseAuthStorageKey: authStorageKey(fixtureProject),
    localAuthChangeEvent: 'pancake-local-auth-change',
    supabase: { auth: {
        getSession: async () => {
            const { refreshIdentity } = readStoredAuth(localStorage, fixtureProject)
            if (refreshIdentity) localStorage.setItem(key, JSON.stringify(authSession(refreshIdentity.userId)))
            return { data: { session: readStoredAuth(localStorage, fixtureProject).session }, error: null }
        },
        onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
        startAutoRefresh() {},
    } },
}))

const key = authStorageKey(fixtureProject)
const saved = 'pancake-saved-players-v1:owner:league:manager'
const mount = () => act(async () => { render(createElement(AuthProvider)) })
const resume = () => act(async () => { window.dispatchEvent(new StorageEvent('storage', { key })) })

afterEach(() => {
    cleanup()
    setSessionOwner(null)
    localStorage.clear()
})

// A damaged launch may go straight to sign-in without ever loading the Players tab.
it('removes disk-only saved lists across leagues before Players opens', async () => {
    localStorage.setItem(key, '{"user":')
    localStorage.setItem(saved, JSON.stringify(['Player001']))
    const second = 'pancake-saved-players-v1:owner:second:manager-2'
    localStorage.setItem(second, JSON.stringify(['Player002']))
    await mount()
    expect([localStorage.getItem(saved), localStorage.getItem(second)]).toEqual([null, null])
})

// Neither an in-memory fallback nor a parsed old envelope may resurrect private data.
it.each(['damage', 'sign-out', 'account switch'])('clears Saved on %s without erasing it on an ordinary online renewal', async transition => {
    const { readSavedPlayersCache, writeSavedPlayersCache } = await import('@/lib/saved-players')
    localStorage.setItem(key, JSON.stringify(authSession('owner')))
    await mount()
    writeSavedPlayersCache('owner', 'league', 'manager', ['Player001'])
    const memberships = 'pancake:league-memberships:v1:owner'
    writePersistentCache(memberships, [{ team_name: 'Gold' }])
    const original = localStorage.getItem(memberships)!
    const rows = readPersistentCache<{ team_name: string }[]>(memberships)!
    rows[0].team_name = 'Unsaved name'
    localStorage.setItem(key, JSON.stringify(authSession('owner', Math.floor(Date.now() / 1000) - 1)))
    await resume()
    expect(readSavedPlayersCache('owner', 'league', 'manager')).toEqual(['Player001'])
    if (transition === 'damage') localStorage.setItem(key, '{"user":')
    else if (transition === 'sign-out') localStorage.removeItem(key)
    else localStorage.setItem(key, JSON.stringify(authSession('other')))
    await resume()
    expect(sessionOwner()).toBe(transition === 'account switch' ? 'other' : null)
    expect.soft(localStorage.getItem(saved)).toBeNull()
    localStorage.removeItem(saved)
    expect.soft(readSavedPlayersCache('owner', 'league', 'manager')).toEqual([])
    localStorage.setItem(memberships, original)
    expect(readPersistentCache(memberships)).toEqual([{ team_name: 'Gold' }])
})
