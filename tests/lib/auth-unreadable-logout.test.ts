// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest'
import { createAuthInvalidation } from '@/lib/auth-invalidation'
import { authStorageKey } from '@/lib/auth-session'
import { createAuthStorage } from '@/lib/auth-storage'
import { authSession, fixtureProject } from '../helpers/auth-session'

const key = authStorageKey(fixtureProject)

afterEach(() => {
    localStorage.clear()
    sessionStorage.clear()
})

// A temporary read failure may hold queued work, but it must never hide a logout from another tab.
it.each(['owner', 'other'])('reports logout during a blocked read only until a new login as %s', async account => {
    const saved = JSON.stringify(authSession('owner'))
    localStorage.setItem(key, saved)
    let blocked = false
    const shared = createAuthStorage(() => ({
        getItem(name) {
            if (name === key && blocked) throw new DOMException('Storage unavailable', 'SecurityError')
            return localStorage.getItem(name)
        },
        setItem: (name, value) => localStorage.setItem(name, value),
        removeItem: name => localStorage.removeItem(name),
    }))
    const observed: unknown[] = []
    const tab = createAuthInvalidation(shared, createAuthStorage(() => sessionStorage), key, () => {
        observed.push(tab.read(key))
    })
    const peer = createAuthInvalidation(createAuthStorage(() => localStorage), createAuthStorage(() => null), key, () => {})
    expect(tab.read(key).value).toBe(saved)
    blocked = true
    const unreadable = tab.read(key)
    expect(unreadable).toMatchObject({ available: false, value: null })
    peer.invalidate()
    const logout = peer.current()
    tab.receive(logout)
    expect(observed).toEqual([{ available: false, value: null, signedOut: true }])
    expect(tab.read(key)).not.toEqual(unreadable)

    const login = authSession(account)
    await peer.fetch(async () => Response.json(login))(`${fixtureProject}/auth/v1/token?grant_type=password`)
    peer.setItem(key, JSON.stringify(login))
    tab.receive(logout)
    expect(tab.read(key)).toEqual(unreadable)
    blocked = false
    expect(tab.read(key).value).toBe(JSON.stringify(login))
})
