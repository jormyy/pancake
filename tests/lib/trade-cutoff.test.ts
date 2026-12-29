import { expect, it } from 'vitest'
import { tradeCutoffAt } from '@/lib/trade-cutoff'

it.each([
    ['2027-02-11', '2027-02-11T21:00:00-08:00'],
    ['2027-03-14', '2027-03-15T04:00:00Z'],
    ['2027-11-07', '2027-11-08T05:00:00Z'],
])('closes trading at the first Eastern midnight after %s', (deadline, cutoff) => {
    expect(tradeCutoffAt(deadline)).toBe(Date.parse(cutoff))
})
