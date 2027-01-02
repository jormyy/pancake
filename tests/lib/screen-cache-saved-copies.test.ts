// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { cachedScreenView, revalidateScreenVersion, screenCacheKey } from '@/lib/cache/screen-cache'
import { screenScope } from '@/lib/cache/screen-scope'

vi.mock('@/lib/league-version', async original => ({
    ...await original<typeof import('@/lib/league-version')>(),
    readLeagueVersion: async () => ({ version: '5', changes: [], reset: true }),
}))

it('marks a saved copy stale on a version reset without loading it into memory', async () => {
    const scope = screenScope('standings', 'league', 'member', {}, 'account')
    const key = screenCacheKey(scope)
    localStorage.setItem(key, JSON.stringify({ schema: 2, scope, lookupScope: scope, value: {}, version: '9', savedAt: Date.now(), dirty: false }))
    await revalidateScreenVersion(screenScope('roster', 'league', 'member', {}, 'account'))
    expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject({ version: '5', dirty: true })
    // A copy the check had loaded would outlive its removal from the device.
    localStorage.removeItem(key)
    expect(cachedScreenView(scope)).toBeUndefined()
})
