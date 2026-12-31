import { describe, expect, it, vi } from 'vitest'
import { deadlineSummary } from '@/lib/league/deadlines'
import { memberTransactionState } from '@/tests/helpers/fixtures'

vi.mock('@/lib/shared/api', () => ({}))

const rules = { status: 'active', timezone: 'America/Los_Angeles', trade_deadline: '2027-02-11', weekly_add_limit: 5, waiver_mode: 'rolling' } as const
const now = Date.parse('2027-02-04T07:00:00Z')
const pending = (processDate: string) => ({ status: 'pending', processDate })
const transactionState = memberTransactionState({ waiverMode: 'rolling', weeklyAddCount: 3, weeklyAddLimit: 5, addLimitResetsAt: '2027-02-08T05:00:00+00:00' })
const roster = { transactionState, waiverPriority: 3, claims: [pending('2027-02-06'), { ...pending('2027-02-05'), clearsAt: '2027-02-04T23:00:00Z' }, { status: 'succeeded', processDate: '2027-02-02' }] }

describe('My deadlines in League Settings', () => {
    it('separates the next league run from the earliest pending saved date, without spending pending adds', () => {
        const summary = deadlineSummary(rules, false, roster, null, now)
        expect(summary.claims?.title).toBe('Next waiver run: Thu, Feb 4 at 12:00 AM PT')
        expect(summary.claims?.detail).toBe('Your next claim: Fri, Feb 5 at 12:00 AM PT\nPriority #3. Winners go to the back.')
        expect(summary.adds).toMatchObject({ count: '2 of 5', detail: 'Resets Sun, Feb 7 at 9:00 PM PT' })
        expect(summary.refreshAt).toBe(Date.parse('2027-02-04T08:00:00Z'))
    })

    it('combines matching runs across daylight saving and awaits overdue results instead of predicting a winner', () => {
        const claims = [pending('2027-03-15')]
        const before = deadlineSummary(rules, false, { ...roster, claims }, null, Date.parse('2027-03-14T08:00:00Z'))
        expect(before.claims?.title).toBe('Your next claim: Mon, Mar 15 at 12:00 AM PT')
        expect(before.refreshAt).toBe(Date.parse('2027-03-15T07:00:00Z'))
        const after = deadlineSummary(rules, false, { ...roster, claims }, null, Date.parse('2027-03-15T07:00:00Z'))
        expect(after.claims?.title).toContain('Next waiver run: Tue, Mar 16')
        expect(after.claims?.detail).toContain('Awaiting result')
    })

    it('uses the available balance and priority tiebreak, and only confirmed null limits', () => {
        const state = memberTransactionState({ weeklyAddLimit: null, faabBalance: 27 })
        const summary = deadlineSummary({ ...rules, waiver_mode: 'faab', weekly_add_limit: null, trade_deadline: null }, false, { ...roster, claims: [], transactionState: state }, null, now)
        expect(summary.claims?.detail).toBe('$27 available. Top bid wins. Priority breaks ties.')
        expect(summary.adds?.title).toBe('No weekly add limit')
        expect(summary.trades.title).toBe('No trade deadline')
    })

    it('clamps extra usage at zero and expires at the server reset, not phone or league midnight', () => {
        const limit = { ...roster, transactionState: { ...transactionState, weeklyAddCount: 6 } }
        const time = Date.parse('2027-02-08T05:00:00Z')
        const before = deadlineSummary(rules, false, limit, null, time - 1)
        expect(before.adds).toMatchObject({ count: '0 of 5', detail: 'No new claims until Sun, Feb 7 at 9:00 PM PT.' })
        expect(before.refreshAt).toBe(time)
        expect(deadlineSummary(rules, false, limit, null, time).adds).toEqual({ title: 'Weekly adds unknown', unknown: true })
    })

    it('keeps verified facts when dates conflict, are missing or roll into another month', () => {
        const missing = deadlineSummary({ ...rules, trade_deadline: undefined }, false, {
            ...roster, claims: [{ ...pending('2027-02-04'), clearsAt: '2027-02-04T23:00:00Z' }], transactionState: { ...transactionState, addLimitResetsAt: null },
        }, null, now)
        expect(missing.claims).toMatchObject({ title: 'Claim time unknown', detail: 'Priority #3. Winners go to the back.', unknown: true })
        expect(missing.adds).toMatchObject({ detail: 'Reset time unknown', count: '2 of 5', unknown: true })
        expect(missing.trades.title).toBe('Trade deadline unknown')
        const invalid = deadlineSummary({ ...rules, trade_deadline: '2027-02-29' }, false, {
            ...roster, claims: [pending('2027-02-31')], transactionState: { ...transactionState, weeklyAddCount: NaN },
        }, null, now)
        expect(invalid.claims?.unknown).toBe(true)
        expect(invalid.adds?.count).toBeUndefined()
        expect(invalid.trades.unknown).toBe(true)
    })

    it('locks new offers and final acceptance only after the Eastern day, regardless of a previous winner', () => {
        const cutoff = Date.parse('2027-02-12T05:00:00Z')
        const before = deadlineSummary(rules, false, roster, null, cutoff - 1)
        expect(before.trades).toEqual({ title: 'Trades lock Thu, Feb 11 at 9:00 PM PT', detail: 'New offers and final acceptance lock then.' })
        expect(before.refreshAt).toBe(cutoff)
        const winner = { isFinalized: true, winnerId: 'winner' }
        expect(deadlineSummary(rules, false, roster, winner, cutoff).trades.title).toBe('Trades locked')
        const playoffs = { ...rules, status: 'playoffs' } as const
        for (const final of [null, { ...winner, winnerId: null }, { ...winner, isFinalized: false }]) {
            expect(deadlineSummary(playoffs, false, roster, final, cutoff).trades.title).toBe('Trades locked')
        }
        expect(deadlineSummary(playoffs, false, roster, undefined, cutoff).trades.unknown).toBe(true)
        expect(deadlineSummary(playoffs, false, roster, winner, cutoff).trades.title).toBe('The trade deadline no longer applies')
    })

    it.each([
        ['setup', false, 'Trades open after the startup draft'],
        ['drafting', true, 'Trades open after the startup draft'],
        ['drafting', false, 'No trade cutoff during this draft'],
        ['archived', false, 'Archived league. Read-only.'],
        ['offseason', false, 'No offseason trade cutoff'],
    ] as const)('respects %s and startup %s without applying an old cutoff', (status, startup, title) => {
        const summary = deadlineSummary({ ...rules, status }, startup, roster, null, Date.parse('2027-07-04T12:00:00Z'))
        expect(summary.trades.title).toBe(title)
        expect(Boolean(summary.claims && summary.adds)).toBe(status === 'offseason')
    })
})
