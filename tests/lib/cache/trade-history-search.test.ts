// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest'
import { cachedScreenView, clearScreenViews, saveScreenView, screenCacheKey } from '@/lib/cache/screen-cache'
import { screenScope } from '@/lib/cache/screen-scope'
import { openingHistory } from '@/lib/trade-history'

afterEach(() => clearScreenViews())

// Comparing many pick slots in History must not displace previously saved Offers or the opening History page.
it('reclaims older searches before the screens a manager might reopen offline', () => {
    const history = (search: string) => screenScope('trades', 'league', 'member', { tab: 'history', limit: 10, ...openingHistory, search }, 'account')
    const offers = screenScope('trades', 'league', 'member', { tab: 'offers', limit: 10 }, 'account')
    const empty = { trades: [], nextCursor: null, hasMore: false }
    saveScreenView(offers, empty, '1')
    saveScreenView(history(''), { ...empty, historyCount: 0 }, '1')
    for (const year of [2027, 2028, 2029]) {
        for (const round of [1, 2]) {
            for (let slot = 1; slot <= 12; slot++) {
                saveScreenView(history(`${year} ${round}.${String(slot).padStart(2, '0')}`), { ...empty, historyCount: 0 }, '1')
            }
        }
    }
    for (const scope of [offers, history(''), history('2029 2.12')]) {
        expect(cachedScreenView(scope)).toBeDefined()
        expect(localStorage.getItem(screenCacheKey(scope))).not.toBeNull()
    }
    expect(cachedScreenView(history('2027 1.01'))).toBeUndefined()
})
