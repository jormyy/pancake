// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { configureMutationReplay, pendingMutations, replayMutations } from '@/lib/cache/mutation-queue'
import { setSessionOwner } from '@/lib/session-cache-registry'
import { eventEnabled, setNotificationCategory, notificationEvents, updateNotificationPreferences, type NotificationPreferences } from '@/lib/notification-preferences'

const preferences = (tradeEnabled: boolean, waiverEnabled: boolean): NotificationPreferences => ({
    tradeEnabled,
    waiverEnabled,
    draftEnabled: true,
    activityEnabled: true,
})

describe('notification preference writer', () => {
    it('serializes a stored v1 full snapshot before a new online patch', async () => {
        setSessionOwner('manager')
        const first = Promise.withResolvers<void>()
        const full = { p_kind: 'notifications', p_settings: { userId: 'manager', ...preferences(false, true) } }
        const id = crypto.randomUUID()
        localStorage.setItem('pancake:offline-mutations:v1', JSON.stringify([{
            id, accountId: 'manager', transport: 'rpc', leagueId: null, rowIds: ['manager'], status: 'pending', error: null,
            createdAt: Date.now(), path: '/rest/v1/rpc/save_client_settings_atomic', body: JSON.stringify(full),
        }]))
        const write = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValue(undefined)
        configureMutationReplay(write, 'rpc')
        const second = updateNotificationPreferences('manager', { categories: { waiver: false } })
        expect(write).toHaveBeenCalledOnce()
        expect(pendingMutations().map(job => job.id)).toEqual([id, expect.any(String)])
        first.resolve()
        await second.completion
        expect(write.mock.calls.map(([job]) => JSON.parse(job.body))).toEqual([
            full, { p_kind: 'notification_patch', p_settings: { userId: 'manager', categories: { waiver: false } } },
        ])
    })

    it('continues after a permanent refusal without carrying the old choice into another tap', async () => {
        setSessionOwner('manager')
        const write = vi.fn().mockRejectedValueOnce(Object.assign(new Error('Refused'), { status: 409 })).mockResolvedValue(undefined)
        configureMutationReplay(write, 'rpc')
        const first = updateNotificationPreferences('manager', { categories: { trade: true } })
        const second = updateNotificationPreferences('manager', { categories: { waiver: false } })
        await expect(first.completion).rejects.toThrow('Refused')
        await second.completion
        await replayMutations()
        expect(write.mock.calls.map(([job]) => JSON.parse(job.body).p_settings.categories)).toEqual([{ trade: true }, { waiver: false }])
    })
})

describe('event preference resolution', () => {
    it('registers trade_needs_attention as an enabled-by-default trade event', () => {
        expect(notificationEvents).toContainEqual({
            key: 'trade_needs_attention',
            category: 'trade',
            label: 'Needs attention',
            defaultEnabled: true,
            legacy: 'trade_enabled',
        })
        const base = preferences(true, true)
        expect(eventEnabled(base, 'trade_needs_attention')).toBe(true)
        expect(eventEnabled({ ...base, events: { trade_needs_attention: false } }, 'trade_needs_attention')).toBe(false)
        expect(eventEnabled({ ...base, categories: { trade: false } }, 'trade_needs_attention')).toBe(false)
        expect(eventEnabled({ ...base, tradeEnabled: false }, 'trade_needs_attention')).toBe(false)
        expect(eventEnabled({ ...base, masterEnabled: false }, 'trade_needs_attention')).toBe(false)
    })

    it.each(notificationEvents)('$key respects master, category, event and its default', event => {
        const base = preferences(true, true)
        expect(eventEnabled(base, event.key)).toBe(event.defaultEnabled)
        expect(eventEnabled({ ...base, events: { [event.key]: true } }, event.key)).toBe(true)
        expect(eventEnabled({ ...base, events: { [event.key]: false } }, event.key)).toBe(false)
        expect(eventEnabled({ ...base, masterEnabled: false, events: { [event.key]: true } }, event.key)).toBe(false)
        expect(eventEnabled({ ...base, categories: { [event.category]: false }, events: { [event.key]: true } }, event.key)).toBe(false)
        const disabledLegacy = { ...base, tradeEnabled: false, waiverEnabled: false, draftEnabled: false, activityEnabled: false }
        expect(eventEnabled({ ...disabledLegacy, events: { [event.key]: true } }, event.key)).toBe(false)
    })
})

it('enabling one activity category preserves the other legacy opt-outs', () => {
    const original: NotificationPreferences = { ...preferences(true, true), activityEnabled: false,
        categories: { player: true, lineup: true, matchup: true, playoff: true, league: true } }
    const next = setNotificationCategory(original, 'matchup', true)
    expect(next.activityEnabled).toBe(true)
    expect(eventEnabled(next, 'matchup_final')).toBe(true)
    for (const event of ['owned_player_status', 'lineup_empty', 'playoff_clinched', 'league_settings_changed'] as const) {
        expect(eventEnabled({ ...next, events: { [event]: true } }, event)).toBe(false)
    }
    expect(next.tradeEnabled).toBe(true)
})
