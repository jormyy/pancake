// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { boundary, held } from '../../helpers/screen-view-boundary'
import { cachedScreenView, readScreenView, saveScreenView, screenCacheKey } from '@/lib/cache/screen-cache'
import { notifyProfileUpdated } from '@/lib/profile-updates'

const scope = { accountId: 'account', screen: 'profile' } as const
const initial = () => ({
    profile: { id: 'account', display_name: 'June', username: 'junemaple', avatar_url: null },
    preferences: { masterEnabled: true, events: { trade_offered: false } },
})
const cached = () => cachedScreenView<ReturnType<typeof initial>>(scope)?.value
const stored = () => JSON.parse(localStorage.getItem(screenCacheKey(scope))!).value

it('updates only the confirmed name in the saved Profile and retains notification receipts on return', () => {
    const view = initial()
    saveScreenView(scope, view, '0')
    notifyProfileUpdated('account', { display_name: 'June Maple', avatar_url: 'portrait' })
    const expected = initial()
    expected.profile.display_name = 'June Maple'
    expect(cached()).toEqual(expected)
    expect(stored()).toEqual(expected)
    // Settings associates its confirmed opt-outs with the profile view, not with an individual screen mount.
    expect(cached()).toBe(view)
})

it('keeps a newer tab’s notification choices and profile details on disk through a name save', async () => {
    saveScreenView(scope, initial(), '0')
    vi.resetModules()
    const peer = await import('@/lib/cache/screen-cache')
    const newer = initial()
    newer.preferences.masterEnabled = false
    newer.profile.username = 'maple'
    peer.saveScreenView(scope, newer, '0')
    peer.invalidateScreenView(scope)
    notifyProfileUpdated('account', { display_name: 'June Maple' })
    vi.resetModules()
    const reloaded = await import('@/lib/cache/screen-cache')
    expect(reloaded.cachedScreenView(scope)).toMatchObject({ dirty: true, value: {
        profile: { username: 'maple', display_name: 'June Maple' }, preferences: { masterEnabled: false },
    } })
})

it('does not restore a deleted saved Profile when the open tab confirms a name', () => {
    saveScreenView(scope, initial(), '0')
    localStorage.removeItem(screenCacheKey(scope))
    notifyProfileUpdated('account', { display_name: 'June Maple' })
    expect(localStorage.getItem(screenCacheKey(scope))).toBeNull()
    expect(cached()?.profile.display_name).toBe('June Maple')
})

it('rejects a profile read started before the name save and accepts later server changes', async () => {
    saveScreenView(scope, initial(), '0')
    const started = held<void>()
    const old = held<ReturnType<typeof initial>>()
    const confirmed = initial()
    confirmed.profile.display_name = 'June Maple'
    boundary.read.mockImplementationOnce(() => { started.resolve(); return old.promise }).mockResolvedValueOnce(confirmed)
    const reopening = readScreenView(scope)
    await started.promise
    notifyProfileUpdated('account', { display_name: 'June Maple' })
    old.resolve(initial())
    expect(await reopening).toEqual(confirmed)
    expect(stored()).toEqual(confirmed)
    const later = initial()
    later.profile.display_name = 'Maple'
    boundary.read.mockResolvedValueOnce(later)
    await readScreenView(scope)
    expect(cached()).toEqual(later)
})

it('ignores a confirmed name from a former account and never patches a mismatched profile', () => {
    saveScreenView(scope, initial(), '0')
    boundary.owner = 'other'
    notifyProfileUpdated('account', { display_name: 'June Maple' })
    expect(cached()).toEqual(initial())
    const other = { ...scope, accountId: 'other' }
    saveScreenView(other, initial(), '0')
    notifyProfileUpdated('other', { display_name: 'Oak' })
    expect(cachedScreenView(other)?.value).toEqual(initial())
})
