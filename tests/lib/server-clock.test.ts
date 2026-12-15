import { beforeEach, describe, expect, it, vi } from 'vitest'

// Each case is one view response: the server's Date header, and the phone's own clock when the request
// left and when the headers came back. A phone whose clock ran 75 seconds fast showed 0:00 with 55 seconds
// left on a rookie pick, and one running 45 seconds slow showed 1:41 with 0:56 left.
let clock: typeof import('@/lib/server-clock')
beforeEach(async () => {
    vi.resetModules()
    clock = await import('@/lib/server-clock')
})
const at = (iso: string) => Date.parse(iso)

describe('server clock', () => {
    it.each([
        ['75 seconds fast', '2026-06-25T19:01:14.900Z', '2026-06-25T19:01:15.000Z'],
        ['45 seconds slow', '2026-06-25T18:59:14.900Z', '2026-06-25T18:59:15.000Z'],
    ])('puts a phone running %s back on the server clock', (_case, sent, received) => {
        clock.observeServerDate('Thu, 25 Jun 2026 19:00:00 GMT', at(sent), at(received))
        const serverAtReceipt = at(received) + clock.serverClockOffset()
        expect(serverAtReceipt).toBeGreaterThanOrEqual(at('2026-06-25T19:00:00.000Z'))
        expect(serverAtReceipt).toBeLessThanOrEqual(at('2026-06-25T19:00:02.100Z'))
    })

    it('narrows the gap to what every overlapping response allows', () => {
        // The first allows a gap of -75.0 to -72.9 seconds, the second -76.3 to -74.2, so both allow -75.0 to -74.2.
        clock.observeServerDate('Thu, 25 Jun 2026 19:00:00 GMT', at('2026-06-25T19:01:14.900Z'), at('2026-06-25T19:01:15.000Z'))
        clock.observeServerDate('Thu, 25 Jun 2026 19:00:05 GMT', at('2026-06-25T19:01:21.200Z'), at('2026-06-25T19:01:21.300Z'))
        expect(clock.serverClockOffset()).toBeGreaterThanOrEqual(-75_000)
        expect(clock.serverClockOffset()).toBeLessThanOrEqual(-74_200)
    })

    it('follows the phone after its clock is set right mid-session', () => {
        clock.observeServerDate('Thu, 25 Jun 2026 19:00:00 GMT', at('2026-06-25T19:01:14.900Z'), at('2026-06-25T19:01:15.000Z'))
        clock.observeServerDate('Thu, 25 Jun 2026 19:05:00 GMT', at('2026-06-25T19:05:00.200Z'), at('2026-06-25T19:05:00.300Z'))
        expect(clock.serverClockOffset()).toBeGreaterThanOrEqual(-300)
        expect(clock.serverClockOffset()).toBeLessThanOrEqual(1_800)
    })

    it('keeps the phone clock when no response has a readable Date header', () => {
        clock.observeServerDate(null, at('2026-06-25T19:01:14.900Z'), at('2026-06-25T19:01:15.000Z'))
        clock.observeServerDate('soon', at('2026-06-25T19:01:14.900Z'), at('2026-06-25T19:01:15.000Z'))
        expect(clock.serverClockOffset()).toBe(0)
    })

    it('knows the server clock only once a response carried a readable Date header', () => {
        // The auction room reads itself from the server, not its saved copy, until this holds.
        clock.observeServerDate('soon', at('2026-06-25T19:01:14.900Z'), at('2026-06-25T19:01:15.000Z'))
        expect(clock.serverClockKnown()).toBe(false)
        clock.observeServerDate('Thu, 25 Jun 2026 19:00:00 GMT', at('2026-06-25T19:01:14.900Z'), at('2026-06-25T19:01:15.000Z'))
        expect(clock.serverClockKnown()).toBe(true)
    })
})
