import { describe, expect, it } from 'vitest'
import { activeRosterOverflow } from '@/lib/roster-overflow'
import { sendOne } from '@/lib/sending'

describe('active roster overflow', () => {
    it.each([
        [20, 20, 0],
        [22, 20, 2],
        [18, 20, 0],
        [1, 0, 1],
    ])('maps %i active against a %i-player cap to %i excess', (active, cap, expected) => {
        expect(activeRosterOverflow(active, cap)).toBe(expected)
    })

    it('reports no overflow while the league limit is unknown', () => {
        expect(activeRosterOverflow(22, null)).toBe(0)
    })

    it('serializes same-turn recovery mutations and releases ownership afterward', async () => {
        const runRecovery = (recovery: () => Promise<void>) => sendOne('roster:member', { target: 'player', action: 'drop' }, recovery)
        let finishFirst!: () => void
        const firstRecovery = new Promise<void>((resolve) => { finishFirst = resolve })
        const calls: string[] = []

        const first = runRecovery(async () => { calls.push('first'); await firstRecovery })
        const blocked = await runRecovery(async () => { calls.push('second') })
        expect(blocked).toBe('blocked')
        expect(calls).toEqual(['first'])

        finishFirst()
        await expect(first).resolves.toBe('ended')
        await expect(runRecovery(async () => { calls.push('third') })).resolves.toBe('ended')
        expect(calls).toEqual(['first', 'third'])
    })
})
