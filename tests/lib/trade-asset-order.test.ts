import { describe, expect, it } from 'vitest'
import { orderTradeAssets } from '@/lib/trade-assets'

describe('trade asset display order', () => {
    const assets = [
        { id: 'r1-2030', kind: 'pick', round: 1, seasonYear: 2029 },
        { id: 'r1-2029', kind: 'pick', round: 1, seasonYear: 2028 },
        { id: 'r2-2031', kind: 'pick', round: 2, seasonYear: 2030 },
        { id: 'aaron', kind: 'player' },
        { id: 'r1-2031', kind: 'pick', round: 1, seasonYear: 2030 },
        { id: 'r2-2030', kind: 'pick', round: 2, seasonYear: 2029 },
        { id: 'pj', kind: 'player' },
        { id: 'r1-2029-tie', kind: 'pick', round: 1, seasonYear: 2028 },
        { id: 'faab', kind: 'faab' },
    ]

    // Every trade surface lists picks as the Picks screen does: by year, then round, then slot.
    it('keeps players before picks sorted by year and round with stable ties', () => {
        expect(orderTradeAssets(assets).map(asset => asset.id)).toEqual([
            'aaron', 'pj', 'r1-2029', 'r1-2029-tie', 'r1-2030', 'r2-2030', 'r1-2031', 'r2-2031', 'faab',
        ])
    })

    it('orders picks of one year and round by the slot their labels show, unslotted last', () => {
        const picks = [
            { id: 'none', kind: 'pick', round: 1, seasonYear: 2027 },
            { id: 'proj-8', kind: 'pick', round: 1, seasonYear: 2027, projectedSlot: 8 },
            { id: 'draft-2', kind: 'pick', round: 1, seasonYear: 2027, projectedSlot: 9, draftSlot: 2 },
            { id: 'proj-5', kind: 'pick', round: 1, seasonYear: 2027, projectedSlot: 5 },
        ]
        expect(orderTradeAssets(picks).map(asset => asset.id)).toEqual(['draft-2', 'proj-5', 'proj-8', 'none'])
    })

    it('orders dynasty values descending, then names and ids, with missing values last', () => {
        const players = [
            { kind: 'player', playerId: 'missing-b', playerName: 'Beta', tradeValue: null },
            { kind: 'player', playerId: 'low', playerName: 'Low', tradeValue: 100 },
            { kind: 'player', playerId: 'tie-b', playerName: 'Alpha', tradeValue: 800 },
            { kind: 'player', playerId: 'high', playerName: 'High', tradeValue: 900 },
            { kind: 'player', playerId: 'tie-a', playerName: 'Alpha', tradeValue: 800 },
            { kind: 'player', playerId: 'zero', playerName: 'Zero', tradeValue: 0 },
            { kind: 'player', playerId: 'missing-a', playerName: 'Alpha' },
            { kind: 'player', playerId: 'invalid', playerName: 'Invalid', tradeValue: NaN },
        ]
        const expected = ['high', 'tie-a', 'tie-b', 'low', 'zero', 'missing-a', 'missing-b', 'invalid']
        expect(orderTradeAssets(players).map(player => player.playerId)).toEqual(expected)
        expect(orderTradeAssets([...players].reverse()).map(player => player.playerId)).toEqual(expected)
    })

    it.each(['direct', 'wrapped'])('orders %s assets with year-first picks without changing player order or inputs', shape => {
        const items = Object.freeze([
            { kind: 'pick', playerId: '2028-r1', seasonYear: 2028, round: 1 },
            { kind: 'player', playerId: 'low', playerName: 'Low', tradeValue: 100 },
            { kind: 'pick', playerId: '2027-r2', seasonYear: 2027, round: 2 },
            { kind: 'player', playerId: 'tie-b', playerName: 'Alpha', tradeValue: 800 },
            { kind: 'pick', playerId: '2029-r1', seasonYear: 2029, round: 1 },
            { kind: 'player', playerId: 'high', playerName: 'High', tradeValue: 900 },
            { kind: 'pick', playerId: '2027-r1', seasonYear: 2027, round: 1 },
            { kind: 'player', playerId: 'tie-a', playerName: 'Alpha', tradeValue: 800 },
        ].map(item => Object.freeze(item)))
        const before = structuredClone(items)
        const ordered = shape === 'direct' ? orderTradeAssets(items)
            : orderTradeAssets(items.map(asset => ({ asset })), item => item.asset).map(item => item.asset)
        expect(ordered.map(item => item.playerId)).toEqual(['high', 'tie-a', 'tie-b', 'low', '2027-r1', '2027-r2', '2028-r1', '2029-r1'])
        expect(items).toEqual(before)
        expect(ordered.every(item => items.includes(item))).toBe(true)
    })

    it('does not change the array or its assets', () => {
        const frozen = Object.freeze(assets.map(asset => Object.freeze({ ...asset })))
        const before = structuredClone(frozen)
        const ordered = orderTradeAssets(frozen)
        expect(frozen).toEqual(before)
        expect(ordered).not.toBe(frozen)
        expect(ordered.every(asset => frozen.includes(asset))).toBe(true)
    })

    it('orders wrapped display assets without changing their values or routes', () => {
        const wrapped = assets.map(asset => ({ asset, value: 42, recipient: 'team' }))
        expect(orderTradeAssets(wrapped, item => item.asset).map(item => item.asset.id))
            .toEqual(orderTradeAssets(assets).map(asset => asset.id))
        expect(wrapped.every(item => item.value === 42 && item.recipient === 'team')).toBe(true)
    })
})
