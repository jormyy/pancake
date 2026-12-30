import { expect, it } from 'vitest'
import { isPausedClockStatusText } from '@pancake/core'
import { feedClockText, gameClockLabel, gamePeriodLabel } from '@/lib/game-clock'

it.each([
    ['Q1 8:42', '8:42'],
    ['PT08M42.00S', '8:42'],
    ['PT00M45.40S', '0:45'],
    ['q4 0:00.0', '0:00'],
    ['OT 2:15', '2:15'],
    ['2OT 1:05', '1:05'],
    ['7:00 pm ET', null],
    ['Halftime', null],
    ['', null],
    [null, null],
])('reads the feed clock from %s', (text, expected) => {
    expect(feedClockText(text)).toBe(expected)
})

it.each([
    ['Q1 8:42', 'Q1 8:42'],
    ['PT08M42.00S', '8:42'],
    ['1st Qtr 8:42', 'Q1 8:42'],
    ['Q2 0:45', 'Q2 0:45'],
    ['OT1 2:15', 'OT 2:15'],
    ['OT 2:15', 'OT 2:15'],
    ['OT2 1:05', '2OT 1:05'],
    ['2OT 1:05', '2OT 1:05'],
    ['End Q1', 'Q1'],
    ['End of 2nd Qtr', 'Q2'],
    ['Half', 'Half'],
    ['Halftime', 'Half'],
    ['Delayed', 'Delayed'],
    ['Postponed', 'Postponed'],
    ['PPD', 'Postponed'],
])('formats an in-progress feed state: %s', (text, expected) => {
    expect(gameClockLabel({ status: 'InProgress', statusText: text })).toBe(expected)
})

it('uses the structured period and clock when the feed text is missing', () => {
    expect(gameClockLabel({ status: 'InProgress', statusText: null, period: 1, clock: 'PT08M42.00S' })).toBe('Q1 8:42')
    expect(gameClockLabel({ status: 'InProgress', statusText: null, period: 5, clock: 'PT02M15.00S' })).toBe('OT 2:15')
    expect(gameClockLabel({ status: 'InProgress', statusText: null, period: 2 })).toBe('Q2')
})

it('never turns a halftime zero clock into a quarter countdown', () => {
    expect(gameClockLabel({ status: 'InProgress', statusText: 'Halftime', period: 2, clock: 'PT00M00.00S' })).toBe('Half')
})

it('keeps final, scheduled, and missing-clock states distinct', () => {
    expect(gameClockLabel({ status: 'Final', statusText: 'Final', period: 4, clock: 'PT00M00.00S' })).toBe('Final')
    expect(gameClockLabel({ status: 'Scheduled', statusText: '7:00 pm ET' })).toBeNull()
    expect(gameClockLabel({ status: 'InProgress', statusText: null })).toBeNull()
})

it('never invents a running clock when the status is missing or unknown', () => {
    expect(gameClockLabel({ statusText: 'Q1 8:42' })).toBeNull()
    expect(gameClockLabel({ status: null, statusText: 'Q1 8:42' })).toBeNull()
    expect(gameClockLabel({ status: 'Unknown', statusText: 'Q1 8:42', period: 1, clock: 'PT08M42.00S' })).toBeNull()
})

it('keeps known statuses when the status text looks like a clock', () => {
    expect(gameClockLabel({ status: 'InProgress', statusText: 'Q1 8:42' })).toBe('Q1 8:42')
    expect(gameClockLabel({ status: 'Final', statusText: 'Final' })).toBe('Final')
    expect(gameClockLabel({ status: 'InProgress', statusText: 'Delayed' })).toBe('Delayed')
    expect(gameClockLabel({ status: 'InProgress', statusText: 'Postponed' })).toBe('Postponed')
    expect(gameClockLabel({ status: 'Scheduled', statusText: '7:00 pm ET' })).toBeNull()
})

it('never reads a scheduled tip time as a live clock', () => {
    expect(gameClockLabel({ status: 'Scheduled', statusText: '8:42' })).toBeNull()
    expect(feedClockText('6:00 PM')).toBeNull()
})

it.each([
    ['Q1 11:34', 'Q1'],
    ['q4 0:00.0', 'Q4'],
    ['End of 2nd Qtr', 'Q2'],
    ['End Q3', 'Q3'],
    ['Half', 'Half'],
    ['Halftime', 'Half'],
    ['OT 2:00', 'OT'],
    ['OT1 2:00', 'OT'],
    ['OT2 1:04', '2OT'],
    ['2OT 1:04', '2OT'],
    ['3OT', '3OT'],
    ['Final', null],
    ['', null],
    [null, null],
    ['7:00 pm ET', null],
])('reads the live period from %s', (text, expected) => {
    expect(gamePeriodLabel(text)).toBe(expected)
})

it('derives a period from the structured period when the text is empty', () => {
    expect(gamePeriodLabel(null, 1)).toBe('Q1')
    expect(gamePeriodLabel('', 5)).toBe('OT')
    expect(gamePeriodLabel('', 6)).toBe('2OT')
    expect(gamePeriodLabel(null, null)).toBeNull()
})

it.each([
    ['Game delay', 'Delayed'],
    ['Weather delay', 'Delayed'],
    ['Q4 :45.2', 'Q4 0:45'],
    ['Q4 :09.4', 'Q4 0:09'],
    ['45.2 - 4th Quarter', 'Q4 0:45'],
    ['9.4 - 4th Quarter', 'Q4 0:09'],
    ['Q4 45.2', 'Q4 0:45'],
])('formats delay and sub-minute live status %s as %s', (text, expected) => {
    expect(gameClockLabel({ status: 'InProgress', statusText: text })).toBe(expected)
})

it('rejects out-of-range sub-minute clocks, bare decimals without a period, and delay durations', () => {
    expect(feedClockText('Q4 :60.0')).toBeNull()
    expect(feedClockText('Q4 60.5')).toBeNull()
    expect(feedClockText('End Q1')).toBeNull()
    expect(feedClockText('Weather delay 15.0 min')).toBeNull()
    expect(feedClockText('15.0')).toBeNull()
    expect(gameClockLabel({ status: 'InProgress', statusText: 'Weather delay 15.0 min' })).toBe('Delayed')
})

it('preserves tenths for positive sub-second clocks without treating them as paused 0:00', () => {
    expect(feedClockText('PT00M00.30S')).toBe('0:00.3')
    expect(feedClockText('Q1 :00.3')).toBe('0:00.3')
    expect(feedClockText('0.3 - 1st Quarter')).toBe('0:00.3')
    expect(feedClockText('PT00M00.05S')).toBe('0:00.1')
    expect(gameClockLabel({ status: 'InProgress', statusText: 'Q1 :00.3' })).toBe('Q1 0:00.3')
    expect(gameClockLabel({ status: 'InProgress', statusText: '0.3 - 1st Quarter' })).toBe('Q1 0:00.3')
    expect(gameClockLabel({ status: 'InProgress', statusText: null, period: 1, clock: 'PT00M00.30S' })).toBe('Q1 0:00.3')
    expect(isPausedClockStatusText('Q1 0:00.3')).toBe(false)
    expect(isPausedClockStatusText('Q1 0:00')).toBe(true)
})
