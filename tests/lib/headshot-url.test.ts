import { describe, expect, it, vi } from 'vitest'
import { playerHeadshotUrl } from '@/lib/format'

vi.mock('@/lib/shared/api', () => ({ API_URL: 'http://127.0.0.1:54321/functions/v1/api' }))

describe('playerHeadshotUrl', () => {
    it('reads the photo from the league CDN, not through the API, and only for a real player id', () => {
        expect(playerHeadshotUrl('1629018')).toBe('https://cdn.nba.com/headshots/nba/latest/260x190/1629018.png')
        expect(playerHeadshotUrl('IOS67')).toBeNull()
    })

    it('returns null when nbaId is absent (avatar falls back to initials)', () => {
        expect(playerHeadshotUrl(null)).toBeNull()
    })
})
