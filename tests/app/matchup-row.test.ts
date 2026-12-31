// @vitest-environment happy-dom
import React from 'react'
import { act, render, fireEvent, type RenderResult } from '@testing-library/react'
import { elements, findAllByTestId, findByLabel, findByTestId, labelOf, textHosts } from '@/tests/helpers/dom-tree'
import { findAllMocks } from '@/tests/helpers/mock-host'
import { afterEach, expect, it, vi } from 'vitest'
import { MatchupRow, sameMatchupGame } from '@/components/MatchupRow'
import { compactPlayerTextWidth } from '@/lib/matchup-row-layout'
import type { LiveStatLine } from '@/lib/games'

vi.mock('@/lib/window-dimensions', () => ({ useWindowDimensions: () => ({ width: 402, height: 874 }) }))
vi.mock('@/components/Motion', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ LivePulse: mockHost('LivePulse'), PressButton: mockHost('PressButton'), MotionView: mockHost('MotionView') }) })
vi.mock('@/components/Avatar', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Avatar: mockHost('Avatar') }) })
vi.mock('@/components/Badge', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ InjuryBadge: mockHost('InjuryBadge') }) })
vi.mock('@/components/PosTag', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ PosTag: mockHost('PosTag') }) })
vi.mock('@/lib/shared/api', () => ({ API_URL: 'http://127.0.0.1:57121/functions/v1/api' }))
vi.mock('@/lib/scoring', () => ({ computeLiveFantasyPoints: () => 0 }))
// happy-dom drops color-mix(), so tints render as rgba() with their alpha kept.
vi.mock('@/constants/tokens', async original => ({ ...await original<typeof import('@/constants/tokens')>(), alpha: (_color: string, a: number) => `rgba(1, 2, 3, ${a})` }))

let screen: RenderResult
afterEach(async () => { await act(async () => screen?.unmount()) })

const rowPlayer = (playerId: string, nbaTeam: string, injuryStatus: string | null = null) => ({ rosterPlayerId: playerId, playerId, displayName: playerId, position: 'PG', eligiblePositions: ['PG'], nbaTeam, injuryStatus, nbaId: null })
const rowProps = () => ({ myPlayer: rowPlayer('Mine', 'TOR', 'DTD'), oppPlayer: rowPlayer('Theirs', 'OKC', 'Out'), slotType: 'PG', slotIndex: 0, playingTeams: new Set(['TOR', 'OKC']), liveStats: new Map(), liveTeams: new Set<string>(), scoringSettings: {}, teamMatchups: new Map([['TOR', { opponent: 'OKC', isHome: false }], ['OKC', { opponent: 'TOR', isHome: true }]]), compact: true })

it.each(['1629018', 'IOS67', null])('retains valid headshots on wide rows: %s', async nbaId => {
    const props = rowProps()
    await act(async () => { screen = render(React.createElement(MatchupRow, { ...props, myPlayer: { ...props.myPlayer, nbaId }, compact: false })) })
    expect(findAllMocks(screen.baseElement, 'Avatar')[0].props.uri).toBe(nbaId === '1629018' ? 'http://127.0.0.1:57121/functions/v1/api/players/headshot/1629018' : undefined)
})

it.each([
    [true, 34, 32],
    [false, 34, 32],
])('keeps full portraits for every row width (compact=%s)', async (compact, frame, size) => {
    await act(async () => { screen = render(React.createElement(MatchupRow, { ...rowProps(), compact })) })
    const frames = findAllByTestId(screen.baseElement, 'matchup-player-avatar')
    expect(frames.every(node => node.style.width === `${frame}px`)).toBe(true)
    expect(findAllMocks(screen.baseElement, 'Avatar').every(node => node.props.size === size)).toBe(true)
})

it.each([375, 390])('keeps 34px portraits at a %spx viewport', async viewport => {
    await act(async () => { screen = render(React.createElement(MatchupRow, { ...rowProps(), compactTextWidth: compactPlayerTextWidth(viewport) })) })
    expect(compactPlayerTextWidth(viewport)).toBeCloseTo(viewport === 375 ? 73.5 : 81)
    expect(findAllByTestId(screen.baseElement, 'matchup-player-avatar').every(node => node.style.width === '34px')).toBe(true)
    expect(findAllMocks(screen.baseElement, 'Avatar').every(node => node.props.size === 32)).toBe(true)
})

it('keeps the first initial for every multi-part name', async () => {
    const myPlayer = { ...rowPlayer('Mine', 'TOR'), displayName: 'Fred VanVleet', nbaTeam: null, injuryStatus: null }
    const oppPlayer = { ...rowPlayer('Theirs', 'OKC'), displayName: 'Davis VanVleet', nbaTeam: null, injuryStatus: null }
    const props = { ...rowProps(), myPlayer, oppPlayer, compactTextWidth: 55 }
    await act(async () => { screen = render(React.createElement(MatchupRow, props)) })
    const names = () => findAllByTestId(screen.baseElement, 'matchup-player-name').map(node => node.textContent)
    expect(names()).toEqual(['F. VanV…', 'D. VanV…'])
    await act(async () => screen.rerender(React.createElement(MatchupRow, { ...props, compactTextWidth: 200 })))
    expect(names()).toEqual(['F. VanVleet', 'D. VanVleet'])
})

it('reserves the team logo and inline injury badge in the compact name width', async () => {
    const base = { ...rowProps(), oppPlayer: null, compactTextWidth: 73.5 }
    const player = { ...rowPlayer('Mine', 'TOR'), displayName: 'Victor Wembanyama', injuryStatus: 'Questionable' }
    await act(async () => { screen = render(React.createElement(MatchupRow, { ...base, myPlayer: player })) })
    const name = () => findByTestId(screen.baseElement, 'matchup-player-name').textContent
    expect(name()).toBe('V. W…')
    await act(async () => screen.rerender(React.createElement(MatchupRow, { ...base, myPlayer: { ...player, nbaTeam: null, injuryStatus: null } })))
    expect(name()).toBe('V. Wembany…')
})

it('opens profiles and scores while positions stay plain labels', async () => {
    const props = rowProps(), onOpenPlayer = vi.fn(), onOpenDetails = vi.fn()
    await act(async () => { screen = render(React.createElement(MatchupRow, { ...props, onOpenPlayer, onOpenDetails })) })
    const press = async (label: string) => act(async () => fireEvent.click(findByLabel(screen.baseElement, label)))
    await press('Open Mine player profile')
    await press('Open Theirs player profile')
    expect(onOpenPlayer.mock.calls).toEqual([[props.myPlayer], [props.oppPlayer]])
    expect(onOpenDetails).not.toHaveBeenCalled()
    await press('Score breakdown for Mine')
    await press('Score breakdown for Theirs')
    expect(onOpenDetails).toHaveBeenCalledTimes(2)
    expect(onOpenPlayer).toHaveBeenCalledTimes(2)
    const position = findByLabel(screen.baseElement, 'PG slot, Mine')
    expect(position.tagName).toBe('DIV')
    expect(position.getAttribute('role')).toBeNull()
    // A position is a plain label: pressing it opens nothing.
    await act(async () => { fireEvent.click(position) })
    expect(onOpenDetails).toHaveBeenCalledTimes(2)
    expect(onOpenPlayer).toHaveBeenCalledTimes(2)
    expect(elements(screen.baseElement).filter(node => String(labelOf(node) ?? '').startsWith('Select '))).toEqual([])
})

it('labels each empty position individually', async () => {
    await act(async () => { screen = render(React.createElement(MatchupRow, { ...rowProps(), myPlayer: null, slotType: 'BE', slotIndex: 2 })) })
    const position = findByLabel(screen.baseElement, 'Empty BE slot 3')
    expect(position.tagName).toBe('DIV')
    expect(textHosts(position).map(node => node.textContent)).toEqual(['BE'])
})

it('keeps injuries beside names and games visible without no-game team text', async () => {
    const props = rowProps()
    await act(async () => { screen = render(React.createElement(MatchupRow, props)) })
    const texts = () => textHosts(screen.baseElement).map(node => node.textContent)
    expect(findAllByTestId(screen.baseElement, 'injury-tag').map(tag => [tag.textContent, labelOf(tag)])).toEqual([['DTD', 'Day-To-Day'], ['OUT', 'Out']])
    const lines = findAllByTestId(screen.baseElement, 'matchup-game-line')
    expect(lines.map(labelOf)).toEqual(['TOR @ OKC', 'OKC vs TOR'])
    expect(lines.map(line => [...line.querySelectorAll<HTMLElement>('img')].map(logo => logo.getAttribute('alt')))).toEqual([['OKC'], ['TOR']])
    expect(findAllByTestId(screen.baseElement, 'matchup-player-name').map(name => [...name.parentElement!.querySelectorAll<HTMLElement>('img')].map(logo => logo.getAttribute('alt')))).toEqual([['TOR'], ['OKC']])
    for (const badge of findAllMocks(screen.baseElement, 'InjuryBadge')) {
        expect(textHosts(badge.parentElement!).some(node => ['Mine', 'Theirs'].includes(node.textContent))).toBe(true)
    }
    await act(async () => screen.rerender(React.createElement(MatchupRow, { ...props, playingTeams: new Set<string>(), teamMatchups: new Map<string, { opponent: string; isHome: boolean }>() })))
    expect(texts().join(' ')).not.toMatch(/TOR|OKC|OFF|No game/)
    expect(findAllByTestId(screen.baseElement, 'matchup-game-line')).toHaveLength(0)
    expect(texts().filter(text => text === '-')).toHaveLength(2)
    expect(texts()).not.toContain('0')
})

it('renders the game line and tip time together on the first row commit', async () => {
    const commits: string[][] = []
    const props = { ...rowProps(), myPlayer: rowPlayer('Mine', 'WAS'), oppPlayer: rowPlayer('Theirs', 'CLE'), teamMatchups: new Map([
        ['WAS', { opponent: 'CLE', isHome: false, gameTime: '2026-10-28T23:00:00Z', timezone: 'America/New_York', status: 'Scheduled' }],
        ['CLE', { opponent: 'WAS', isHome: true, gameTime: '2026-10-28T23:00:00Z', timezone: 'America/New_York', status: 'Scheduled' }],
    ]) }
    await act(async () => {
        screen = render(React.createElement(React.Profiler, { id: 'row', onRender: () => commits.push(findAllByTestId(screen.baseElement, 'matchup-game-line').map(labelOf).filter((value): value is string => typeof value === 'string')) }, React.createElement(MatchupRow, props)))
    })
    expect(commits).toHaveLength(1)
    expect(commits[0].filter(text => / (vs|@) /.test(text))).toEqual(['WAS @ CLE 7:00 PM', 'CLE vs WAS 7:00 PM'])
})

it.each([true, false])('never shows lineup pin tags in matchup rows (compact=%s); pins live on Roster', async compact => {
    const props = rowProps()
    await act(async () => { screen = render(React.createElement(MatchupRow, {
        ...props, compact,
        myPlayer: { ...props.myPlayer, lineupPin: 'start' }, oppPlayer: { ...props.oppPlayer, lineupPin: 'bench' },
    })) })
    expect(elements(screen.baseElement).filter(node => /^Pinned to /.test(String(labelOf(node))))).toHaveLength(0)
})

it('bolds only scores from finished games, not live or upcoming ones', async () => {
    const props = { ...rowProps(), myPlayer: rowPlayer('Mine', 'TOR'), oppPlayer: rowPlayer('Theirs', 'OKC'), liveTeams: new Set(['OKC']), teamMatchups: new Map([
        ['TOR', { opponent: 'BOS', isHome: false, status: 'Final' }],
        ['OKC', { opponent: 'DEN', isHome: true, status: 'InProgress' }],
    ]) }
    await act(async () => { screen = render(React.createElement(MatchupRow, props)) })
    // fptsFinal is extrabold; every other score keeps fptsNum's medium weight.
    const weight = (name: string) => String(findByLabel(screen.baseElement, `Score breakdown for ${name}`).querySelector<HTMLElement>('span')!.className)
        .split(' ').includes('fptsFinal') ? '800' : '500'
    expect(weight('Mine')).toBe('800')
    expect(weight('Theirs')).toBe('500')
    await act(async () => screen.rerender(React.createElement(MatchupRow, { ...props, teamMatchups: new Map([['TOR', { opponent: 'BOS', isHome: false, status: 'Scheduled' }], ['OKC', { opponent: 'DEN', isHome: true, status: 'Final' }]]) })))
    expect(weight('Mine')).toBe('500')
    expect(weight('Theirs')).toBe('800')
})

it.each([['PG', true], ['C', true], ['UTIL', true], ['IR', true], ['BE', false], ['TX', false]])('weights the %s slot label heavier: %s, on the same faint tint', async (slotType, strong) => {
    await act(async () => { screen = render(React.createElement(MatchupRow, { ...rowProps(), slotType })) })
    const chip = findByLabel(screen.baseElement, `${slotType} slot, Mine`)
    expect(chip.style.backgroundColor).toBe('rgba(1, 2, 3, 0.13)')
    // slotChipText is extrabold and slotChipTextStrong black.
    expect(String(chip.querySelector<HTMLElement>('span')!.className).split(' ').includes('slotChipTextStrong')).toBe(strong)
})

it.each([
    ['Scheduled', false, undefined, '-'],
    ['InProgress', true, undefined, '0'],
    ['Final', false, undefined, '0'],
    ['Scheduled', false, { didNotPlay: true }, '0'],
])('shows a dash until the game starts (%s, live %s)', async (status, live, stats, expected) => {
    const props = { ...rowProps(), myPlayer: rowPlayer('Mine', 'TOR'), oppPlayer: null, liveTeams: new Set(live ? ['TOR'] : []),
        liveStats: new Map(stats ? [['Mine', stats]] : []),
        teamMatchups: new Map([['TOR', { opponent: 'OKC', isHome: false, status }]]) }
    await act(async () => { screen = render(React.createElement(MatchupRow, props as unknown as React.ComponentProps<typeof MatchupRow>)) })
    expect(screen.baseElement.querySelector<HTMLElement>('[aria-label="Score breakdown for Mine"]')!.querySelector<HTMLElement>('span')!.textContent).toBe(expected)
})

it.each([true, false])('centres an empty slot on a single line (compact=%s)', async compact => {
    await act(async () => { screen = render(React.createElement(MatchupRow, { ...rowProps(), oppPlayer: null, compact })) })
    const body = screen.baseElement.querySelector<HTMLElement>('[aria-label="No starter"]')!
    expect(textHosts(body)).toHaveLength(1)
    // playerBlock centres its content vertically.
    expect(String(body.className).split(' ')).toContain('playerBlock')
})

it('shows a dash until the game starts, then the real score, and highlights live players', async () => {
    const props = { ...rowProps(), myPlayer: rowPlayer('Mine', 'TOR'), oppPlayer: rowPlayer('Theirs', 'OKC'), projections: new Map([['Mine', 42.84], ['Theirs', 18]]) }
    await act(async () => { screen = render(React.createElement(MatchupRow, props)) })
    const scores = () => ['Mine', 'Theirs'].map(name => findByLabel(screen.baseElement, `Score breakdown for ${name}`).querySelector<HTMLElement>('span')!)
    expect(scores().map(score => score.textContent)).toEqual(['-', '-'])
    await act(async () => screen.rerender(React.createElement(MatchupRow, { ...props, liveStats: new Map([['Mine', { didNotPlay: false } as LiveStatLine]]), liveTeams: new Set(['TOR']) })))
    expect(scores().map(score => score.textContent)).toEqual(['0', '-'])
    const highlighted = elements(screen.baseElement).filter(node => node.tagName === 'DIV' && /\bsideActive(?:Left|Right)\b/.test(String(node.className)))
    expect(highlighted).toHaveLength(1)
    await act(async () => screen.rerender(React.createElement(MatchupRow, { ...props, slotType: 'IR' })))
    expect(scores().map(score => score.textContent)).toEqual(['-', '-'])
})

const liveMatchups = (statusLabel: string | null, clockUnavailable: boolean, statusText: string | null = 'Q1 8:42') =>
    new Map([
        ['TOR', { opponent: 'OKC', isHome: false, status: 'InProgress', statusText, statusLabel, clockUnavailable }],
        ['OKC', { opponent: 'TOR', isHome: true, status: 'InProgress', statusText, statusLabel, clockUnavailable }],
    ])

const unavailableProps = (statusLabel: string | null, clockUnavailable: boolean, statusText: string | null = 'Q1 8:42') => {
    const props = rowProps()
    return { ...props, myPlayer: rowPlayer('Mine', 'TOR'), oppPlayer: rowPlayer('Theirs', 'OKC'),
        liveStats: new Map([['Mine', { didNotPlay: false } as LiveStatLine], ['Theirs', { didNotPlay: false } as LiveStatLine]]),
        liveTeams: new Set(['TOR', 'OKC']), teamMatchups: liveMatchups(statusLabel, clockUnavailable, statusText) }
}

it.each([true, false])('marks both sides when an in-progress game time is unavailable (compact=%s)', async compact => {
    await act(async () => { screen = render(React.createElement(MatchupRow, { ...unavailableProps(null, true), compact })) })
    const lines = () => findAllByTestId(screen.baseElement, 'matchup-game-line')
    expect(lines().map(labelOf)).toEqual(['TOR @ OKC, game time unavailable', 'OKC vs TOR, game time unavailable'])
    expect(lines().map(line => textHosts(line).map(node => node.textContent))).toEqual([['@', 'Time N/A'], ['vs', 'Time N/A']])
    expect(lines().map(line => [...line.querySelectorAll<HTMLElement>('img')].map(logo => logo.getAttribute('alt')))).toEqual([['OKC'], ['TOR']])
    // detailRow keeps the game line height.
    expect(String(lines()[0].parentElement!.className).split(' ')).toContain('detailRow')
    expect(['Mine', 'Theirs'].map(name => findByLabel(screen.baseElement, `Score breakdown for ${name}`).querySelector<HTMLElement>('span')!.textContent)).toEqual(['0', '0'])
})

it('restores a verified live clock after the feed recovers', async () => {
    const props = unavailableProps(null, true)
    await act(async () => { screen = render(React.createElement(MatchupRow, props)) })
    expect(findAllByTestId(screen.baseElement, 'matchup-game-line').map(labelOf)).toEqual(['TOR @ OKC, game time unavailable', 'OKC vs TOR, game time unavailable'])
    await act(async () => screen.rerender(React.createElement(MatchupRow, { ...props, teamMatchups: liveMatchups('Q1 8:42', false) })))
    expect(findAllByTestId(screen.baseElement, 'matchup-game-line').map(labelOf)).toEqual(['TOR @ OKC Q1 8:42', 'OKC vs TOR Q1 8:42'])
    expect(textHosts(screen.baseElement).filter(node => node.textContent === 'Time N/A')).toHaveLength(0)
})

it('keeps a final game label unchanged', async () => {
    await act(async () => { screen = render(React.createElement(MatchupRow, unavailableProps('Final', false, 'Final'))) })
    expect(findAllByTestId(screen.baseElement, 'matchup-game-line').map(labelOf)).toEqual(['TOR @ OKC Final', 'OKC vs TOR Final'])
    expect(textHosts(screen.baseElement).filter(node => node.textContent === 'Time N/A')).toHaveLength(0)
})

it('keeps a verified period from a healthy partial feed', async () => {
    await act(async () => { screen = render(React.createElement(MatchupRow, unavailableProps('Q2', false, 'Q2'))) })
    expect(findAllByTestId(screen.baseElement, 'matchup-game-line').map(labelOf)).toEqual(['TOR @ OKC Q2', 'OKC vs TOR Q2'])
    expect(textHosts(screen.baseElement).filter(node => node.textContent === 'Time N/A')).toHaveLength(0)
})

it('detects a clock availability change on otherwise identical games', () => {
    const game = { opponent: 'OKC', isHome: true, status: 'InProgress', statusText: 'Q1 8:42', statusLabel: null }
    expect(sameMatchupGame({ ...game, clockUnavailable: true }, { ...game, clockUnavailable: true })).toBe(true)
    expect(sameMatchupGame({ ...game, clockUnavailable: true }, { ...game, clockUnavailable: false })).toBe(false)
})

it('leaves room for the team abbreviation after a compact logo fails without losing the player suffix', async () => {
    const myPlayer = rowPlayer('E2E Player001', 'ATL')
    const props = { ...rowProps(), myPlayer, oppPlayer: null, compactTextWidth: compactPlayerTextWidth(390) }
    screen = render(React.createElement(MatchupRow, props))
    const name = findByTestId(screen.baseElement, 'matchup-player-name')
    const withLogo = name.textContent!
    fireEvent.error(name.parentElement!.querySelector('img')!)
    expect(name.nextElementSibling?.textContent).toBe('ATL')
    expect(name.textContent!.length).toBeLessThan(withLogo.length)
    expect(name.textContent).toMatch(/^E\. P.+…001$/)
    expect(findByLabel(screen.baseElement, 'Open E2E Player001 player profile')).toBeTruthy()
    screen.rerender(React.createElement(MatchupRow, { ...props, myPlayer: rowPlayer('E2E Player008', 'MIA') }))
    screen.rerender(React.createElement(MatchupRow, props))
    expect(findByTestId(screen.baseElement, 'matchup-player-name').textContent).toBe(withLogo)
})
