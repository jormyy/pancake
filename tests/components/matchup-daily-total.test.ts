// @vitest-environment happy-dom
import React from 'react'
import { act, render, type RenderResult } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { MatchupLineupView } from '@/components/MatchupLineupView'
import { matchupDailyTotal } from '@/lib/matchup-daily-total'
import { layout } from '@/constants/tokens'
import type { LiveStatLine } from '@/lib/games'
import type { LineupPlayer, LineupSlot } from '@/lib/lineup'
import { findAllByTestId, findByTestId, textHosts, elements } from '../helpers/dom-tree'

vi.mock('@/lib/window-dimensions', () => ({ useWindowDimensions: () => ({ width: 390, height: 844 }) }))
vi.mock('@/components/Motion', () => ({ LivePulse: 'LivePulse', PressButton: 'PressButton', MotionView: 'MotionView' }))
vi.mock('@/components/Avatar', () => ({ Avatar: 'Avatar' }))
vi.mock('@/components/Badge', () => ({ InjuryBadge: 'InjuryBadge' }))
vi.mock('@/components/PosTag', () => ({ PosTag: 'PosTag' }))
vi.mock('@/lib/supabase', () => ({ supabase: {} }))
vi.mock('@/lib/shared/api', () => ({ API_URL: 'http://127.0.0.1:60521/functions/v1/api' }))

const player = (id: string): LineupPlayer => ({
    rosterPlayerId: id, playerId: id, displayName: id, position: 'PG', eligiblePositions: ['PG'], nbaTeam: 'TOR', injuryStatus: null, nbaId: null,
})
const starter = (id: string): LineupSlot => ({ slotType: 'PG', player: player(id) })
const line = (changes: Partial<LiveStatLine> = {}): LiveStatLine => ({
    points: 0, rebounds: 0, assists: 0, steals: 0, blocks: 0, turnovers: 0, threeMade: 0,
    fgMade: 0, fgAttempted: 0, ftMade: 0, ftAttempted: 0, fouls: 0, doubleDouble: false,
    tripleDouble: false, minutesPlayed: 0, didNotPlay: false, ...changes,
})
const settings = { points: 1, rebounds: 1.5, assists: 2, turnovers: -1, double_double: 3 }
let screen: RenderResult
afterEach(async () => { await act(async () => screen?.unmount()) })

it('sums only starter stat lines with the league scoring settings', () => {
    const stats = new Map([
        ['first', line({ points: 12, rebounds: 3, assists: 4, turnovers: 2 })],
        ['second', line({ points: 10, rebounds: 10, doubleDouble: true })],
        ['bench', line({ points: 99 })],
        ['out', line({ points: 99, didNotPlay: true })],
    ])
    expect(matchupDailyTotal([starter('first'), starter('second'), starter('out'), starter('missing'), { slotType: 'C', player: null }], stats, settings)).toBe(50.5)
})

it.each([
    [[], new Map<string, LiveStatLine>(), null],
    [[starter('missing')], new Map<string, LiveStatLine>(), null],
    [[starter('out')], new Map([['out', line({ didNotPlay: true })]]), null],
    [[starter('zero')], new Map([['zero', line()]]), 0],
    [[starter('negative')], new Map([['negative', line({ turnovers: 3 })]]), -3],
] as const)('distinguishes missing or DNP lines from zero and negative scores: %s', (starters, stats, expected) => {
    expect(matchupDailyTotal(starters, stats, settings)).toBe(expected)
})

const props = (): React.ComponentProps<typeof MatchupLineupView> => ({
    myLineup: { starters: [starter('Mine'), starter('Other')], bench: [player('Bench player')], ir: [], taxi: [] },
    oppLineup: { starters: [starter('Theirs'), starter('Out')], bench: [], ir: [], taxi: [] },
    playingTeams: new Set(['TOR']), liveTeams: new Set(['TOR']), scoringSettings: settings,
    liveStats: new Map([
        ['Mine', line({ points: 12, assists: 2 })], ['Other', line({ points: 3, rebounds: 3 })],
        ['Theirs', line({ turnovers: 2 })], ['Out', line({ didNotPlay: true })], ['Bench player', line({ points: 99 })],
    ]),
    teamMatchups: new Map(), statColumns: null, onOpenDetails: vi.fn(), onOpenPlayer: vi.fn(),
    capacity: { bench: 1, ir: 0, taxi: 0 }, compact: true, dense: true,
})
const totals = () => ['left', 'right'].map(side => findByTestId(screen.baseElement, `matchup-daily-total-${side}`).textContent)
// lineupSection rounds each card with radii.xl on the card background and sets no horizontal margin.
const sections = () => elements(screen.baseElement).filter(node => node.tagName === 'DIV' && String(node.className).split(' ').includes('lineupSection'))

it('puts one band after the starters and before the bench, with matching row totals', async () => {
    await act(async () => { screen = render(React.createElement(MatchupLineupView, props())) })
    expect(findAllByTestId(screen.baseElement, 'matchup-daily-total')).toHaveLength(1)
    expect(totals()).toEqual(['24', '-2'])
    const texts = textHosts(screen.baseElement).map(node => node.textContent)
    expect(texts.indexOf('Daily Total')).toBeGreaterThan(texts.indexOf('Out'))
    expect(texts.indexOf('Daily Total')).toBeLessThan(texts.indexOf('Bench'))
    expect(texts).toContain('16')
    expect(texts).toContain('8')
    expect(texts).toContain('99')
})

it('updates both sides with score revisions, selected-day data, and starter moves', async () => {
    const initial = props()
    await act(async () => { screen = render(React.createElement(MatchupLineupView, initial)) })
    const revised = new Map(initial.liveStats).set('Mine', line({ points: 20 })).set('Theirs', line())
    await act(async () => screen.rerender(React.createElement(MatchupLineupView, { ...initial, liveStats: revised })))
    expect(totals()).toEqual(['28', '0'])
    const moved = { ...initial.myLineup, starters: [starter('Bench player'), starter('Other')], bench: [player('Mine')] }
    await act(async () => screen.rerender(React.createElement(MatchupLineupView, { ...initial, liveStats: revised, myLineup: moved })))
    expect(totals()).toEqual(['107', '0'])
    await act(async () => screen.rerender(React.createElement(MatchupLineupView, { ...initial, liveStats: new Map(), liveTeams: new Set<string>() })))
    expect(totals()).toEqual(['0', '0'])
    const past = new Map([['Mine', line({ points: 8 })], ['Theirs', line({ points: 17 })]])
    await act(async () => screen.rerender(React.createElement(MatchupLineupView, { ...initial, liveStats: past, liveTeams: new Set<string>() })))
    expect(totals()).toEqual(['8', '17'])
})

it('hides lineup slot counts when viewing another team', async () => {
    const counts = () => textHosts(screen.baseElement).map(node => node.textContent).filter(text => typeof text === 'string' && /^\d+\/\d+$/.test(text))
    await act(async () => { screen = render(React.createElement(MatchupLineupView, props())) })
    expect(counts().length).toBeGreaterThan(0)
    await act(async () => screen.rerender(React.createElement(MatchupLineupView, { ...props(), hideSlotCounts: true })))
    expect(counts()).toEqual([])
})

it('keeps phone lineup sections inset and rounded with the summary card', async () => {
    await act(async () => { screen = render(React.createElement(MatchupLineupView, props())) })
    const compactSections = sections()
    expect(compactSections.length).toBeGreaterThan(0)
    expect(layout.pagePadX.compact).toBe(12)
    expect(compactSections.every(section => section.getAttribute('style') === null)).toBe(true)
    await act(async () => screen.rerender(React.createElement(MatchupLineupView, { ...props(), compact: false })))
    const regularSections = sections()
    expect(regularSections.length).toBe(compactSections.length)
    expect(regularSections.every(section => section.getAttribute('style') === null)).toBe(true)
})
