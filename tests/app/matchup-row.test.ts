import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { MatchupRow, sameMatchupGame } from '@/components/MatchupRow'
import { duplicateSurnameKeys } from '@/components/player/matchup-name'
import { compactPlayerTextWidth } from '@/lib/matchup-row-layout'
import type { LiveStatLine } from '@/lib/games'
import { componentTokens } from '@/constants/tokens'

vi.mock('react-native', () => ({ Image: 'Image', Platform: { OS: 'web' }, View: 'View', Text: 'Text', StyleSheet: { create: (value: unknown) => value }, useWindowDimensions: () => ({ width: 402, height: 874 }) }))
vi.mock('@/components/Motion', () => ({ LivePulse: 'LivePulse', MotionPressable: 'MotionPressable', MotionView: 'MotionView' }))
vi.mock('@/components/Avatar', () => ({ Avatar: 'Avatar' }))
vi.mock('@/components/Badge', () => ({ InjuryBadge: 'InjuryBadge' }))
vi.mock('@/components/PosTag', () => ({ PosTag: 'PosTag' }))
vi.mock('@/lib/shared/api', () => ({ API_URL: 'http://127.0.0.1:57121/functions/v1/api' }))
vi.mock('@/lib/scoring', () => ({ computeLiveFantasyPoints: () => 0 }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let screen: ReactTestRenderer
afterEach(async () => { await act(async () => screen?.unmount()) })

const rowPlayer = (playerId: string, nbaTeam: string, injuryStatus: string | null = null) => ({ rosterPlayerId: playerId, playerId, displayName: playerId, position: 'PG', eligiblePositions: ['PG'], nbaTeam, injuryStatus, nbaId: null })
const rowProps = () => ({ myPlayer: rowPlayer('Mine', 'TOR', 'DTD'), oppPlayer: rowPlayer('Theirs', 'OKC', 'Out'), slotType: 'PG', slotIndex: 0, playingTeams: new Set(['TOR', 'OKC']), liveStats: new Map(), liveTeams: new Set<string>(), scoringSettings: {}, teamMatchups: new Map([['TOR', { opponent: 'OKC', isHome: false }], ['OKC', { opponent: 'TOR', isHome: true }]]), compact: true })

it.each(['1629018', 'IOS67', null])('retains valid headshots on wide rows: %s', async nbaId => {
    const props = rowProps()
    await act(async () => { screen = create(React.createElement(MatchupRow, { ...props, myPlayer: { ...props.myPlayer, nbaId }, compact: false })) })
    expect(screen.root.findAllByType('Avatar' as React.ElementType)[0].props.uri).toBe(nbaId === '1629018' ? 'http://127.0.0.1:57121/functions/v1/api/players/headshot/1629018' : undefined)
})

it.each([
    [true, 34, 32],
    [false, 34, 32],
])('keeps full portraits for every row width (compact=%s)', async (compact, frame, size) => {
    await act(async () => { screen = create(React.createElement(MatchupRow, { ...rowProps(), compact })) })
    const frames = screen.root.findAllByProps({ testID: 'matchup-player-avatar' })
    expect(frames.every(node => Object.assign({}, ...[node.props.style].flat(Infinity).filter(Boolean)).width === frame)).toBe(true)
    expect(screen.root.findAllByType('Avatar' as React.ElementType).every(node => node.props.size === size)).toBe(true)
})

it.each([375, 390])('keeps 34px portraits at a %spx viewport', async viewport => {
    await act(async () => { screen = create(React.createElement(MatchupRow, { ...rowProps(), compactTextWidth: compactPlayerTextWidth(viewport) })) })
    expect(compactPlayerTextWidth(viewport)).toBeCloseTo(viewport === 375 ? 79.5 : 87)
    expect(screen.root.findAllByProps({ testID: 'matchup-player-avatar' }).every(node => Object.assign({}, ...[node.props.style].flat(Infinity).filter(Boolean)).width === 34)).toBe(true)
    expect(screen.root.findAllByType('Avatar' as React.ElementType).every(node => node.props.size === 32)).toBe(true)
})

it('drops a unique initial but keeps it for colliding surnames', async () => {
    const myPlayer = { ...rowPlayer('Mine', 'TOR'), displayName: 'Fred VanVleet', nbaTeam: null, injuryStatus: null }
    const oppPlayer = { ...rowPlayer('Theirs', 'OKC'), displayName: 'Davis VanVleet', nbaTeam: null, injuryStatus: null }
    const props = { ...rowProps(), myPlayer, oppPlayer, compactTextWidth: 55, duplicateSurnames: duplicateSurnameKeys([myPlayer.displayName, oppPlayer.displayName]) }
    await act(async () => { screen = create(React.createElement(MatchupRow, props)) })
    const names = () => screen.root.findAllByProps({ testID: 'matchup-player-name' }).map(node => node.props.children)
    expect(names()).toEqual(['F. VanVl…', 'D. VanVl…'])
    await act(async () => screen.update(React.createElement(MatchupRow, { ...props, duplicateSurnames: new Set<string>() })))
    expect(names()).toEqual(['VanVleet', 'VanVleet'])
})

it('reserves the team logo and inline injury badge in the compact name width', async () => {
    const base = { ...rowProps(), oppPlayer: null, compactTextWidth: 79.5 }
    const player = { ...rowPlayer('Mine', 'TOR'), displayName: 'Victor Wembanyama', injuryStatus: 'Questionable' }
    await act(async () => { screen = create(React.createElement(MatchupRow, { ...base, myPlayer: player })) })
    const name = () => screen.root.findByProps({ testID: 'matchup-player-name' }).props.children
    expect(name()).toBe('Wemb…')
    await act(async () => screen.update(React.createElement(MatchupRow, { ...base, myPlayer: { ...player, nbaTeam: null, injuryStatus: null } })))
    expect(name()).toBe('Wembanyama')
})

it('opens profiles and scores while positions stay plain labels', async () => {
    const props = rowProps(), onOpenPlayer = vi.fn(), onOpenDetails = vi.fn()
    await act(async () => { screen = create(React.createElement(MatchupRow, { ...props, onOpenPlayer, onOpenDetails })) })
    const press = async (label: string) => act(async () => screen.root.findByProps({ accessibilityLabel: label }).props.onPress())
    await press('Open Mine player profile')
    await press('Open Theirs player profile')
    expect(onOpenPlayer.mock.calls).toEqual([[props.myPlayer], [props.oppPlayer]])
    expect(onOpenDetails).not.toHaveBeenCalled()
    await press('Score breakdown for Mine')
    await press('Score breakdown for Theirs')
    expect(onOpenDetails).toHaveBeenCalledTimes(2)
    expect(onOpenPlayer).toHaveBeenCalledTimes(2)
    const position = screen.root.findByProps({ accessibilityLabel: 'PG slot, Mine' })
    expect(position.type).toBe('View')
    expect(position.props.onPress).toBeUndefined()
    expect(position.props.accessibilityRole).toBeUndefined()
    expect(screen.root.findAll(node => String(node.props.accessibilityLabel ?? '').startsWith('Select '))).toEqual([])
})

it('labels each empty position individually', async () => {
    await act(async () => { screen = create(React.createElement(MatchupRow, { ...rowProps(), myPlayer: null, slotType: 'BE', slotIndex: 2 })) })
    const position = screen.root.findByProps({ accessibilityLabel: 'Empty BE slot 3' })
    expect(position.type).toBe('View')
    expect(position.findByType('Text' as React.ElementType).props.children).toBe('BE')
})

it('keeps injuries beside names and games visible without no-game team text', async () => {
    const props = rowProps()
    await act(async () => { screen = create(React.createElement(MatchupRow, props)) })
    const texts = () => screen.root.findAllByType('Text' as React.ElementType).map(node => node.props.children)
    expect(screen.root.findAllByProps({ testID: 'injury-tag' }).map(tag => [tag.props.children, tag.props.accessibilityLabel])).toEqual([['DTD', 'Day-To-Day'], ['OUT', 'Out']])
    const lines = screen.root.findAllByProps({ testID: 'matchup-game-line' })
    expect(lines.map(line => line.props.accessibilityLabel)).toEqual(['TOR @ OKC', 'OKC vs TOR'])
    expect(lines.map(line => line.findAllByType('Image' as React.ElementType).map(logo => logo.props.accessibilityLabel))).toEqual([['OKC'], ['TOR']])
    expect(screen.root.findAllByProps({ testID: 'matchup-player-name' }).map(name => name.parent!.findAllByType('Image' as React.ElementType).map(logo => logo.props.accessibilityLabel))).toEqual([['TOR'], ['OKC']])
    for (const badge of screen.root.findAllByType('InjuryBadge' as React.ElementType)) {
        expect(badge.parent!.findAllByType('Text' as React.ElementType).some(node => ['Mine', 'Theirs'].includes(node.props.children))).toBe(true)
    }
    await act(async () => screen.update(React.createElement(MatchupRow, { ...props, playingTeams: new Set<string>(), teamMatchups: new Map<string, { opponent: string; isHome: boolean }>() })))
    expect(texts().join(' ')).not.toMatch(/TOR|OKC|OFF|No game/)
    expect(screen.root.findAllByProps({ testID: 'matchup-game-line' })).toHaveLength(0)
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
        screen = create(React.createElement(React.Profiler, { id: 'row', onRender: () => commits.push(screen.root.findAllByProps({ testID: 'matchup-game-line' }).map(node => node.props.accessibilityLabel).filter((value): value is string => typeof value === 'string')) }, React.createElement(MatchupRow, props)))
    })
    expect(commits).toHaveLength(1)
    expect(commits[0].filter(text => / (vs|@) /.test(text))).toEqual(['WAS @ CLE 7:00 PM', 'CLE vs WAS 7:00 PM'])
})

it.each([true, false])('never shows lineup pin tags in matchup rows (compact=%s); pins live on Roster', async compact => {
    const props = rowProps()
    await act(async () => { screen = create(React.createElement(MatchupRow, {
        ...props, compact,
        myPlayer: { ...props.myPlayer, lineupPin: 'start' }, oppPlayer: { ...props.oppPlayer, lineupPin: 'bench' },
    })) })
    expect(screen.root.findAllByType('View' as React.ElementType).filter(node => /^Pinned to /.test(String(node.props.accessibilityLabel)))).toHaveLength(0)
})

it('bolds only scores from finished games, not live or upcoming ones', async () => {
    const props = { ...rowProps(), myPlayer: rowPlayer('Mine', 'TOR'), oppPlayer: rowPlayer('Theirs', 'OKC'), liveTeams: new Set(['OKC']), teamMatchups: new Map([
        ['TOR', { opponent: 'BOS', isHome: false, status: 'Final' }],
        ['OKC', { opponent: 'DEN', isHome: true, status: 'InProgress' }],
    ]) }
    await act(async () => { screen = create(React.createElement(MatchupRow, props)) })
    const weight = (name: string) => [screen.root.findByProps({ accessibilityLabel: `Score breakdown for ${name}` }).findByType('Text' as React.ElementType).props.style].flat(Infinity)
        .reduce((current: string | undefined, style: { fontWeight?: string } | false | null) => style && style.fontWeight ? style.fontWeight : current, undefined)
    expect(weight('Mine')).toBe('800')
    expect(weight('Theirs')).toBe('500')
    await act(async () => screen.update(React.createElement(MatchupRow, { ...props, teamMatchups: new Map([['TOR', { opponent: 'BOS', isHome: false, status: 'Scheduled' }], ['OKC', { opponent: 'DEN', isHome: true, status: 'Final' }]]) })))
    expect(weight('Mine')).toBe('500')
    expect(weight('Theirs')).toBe('800')
})

it.each([['PG', true], ['C', true], ['UTIL', true], ['IR', true], ['BE', false], ['TX', false]])('weights the %s slot label heavier: %s, on the same faint tint', async (slotType, strong) => {
    await act(async () => { screen = create(React.createElement(MatchupRow, { ...rowProps(), slotType })) })
    const chip = screen.root.findByProps({ accessibilityLabel: `${slotType} slot, Mine` })
    const fill = Object.assign({}, ...[chip.props.style].flat(Infinity).filter(Boolean)).backgroundColor
    const label = Object.assign({}, ...[chip.findByType('Text' as React.ElementType).props.style].flat(Infinity).filter(Boolean))
    expect(fill).toMatch(/rgba|color-mix/)
    expect(label.fontWeight).toBe(strong ? '900' : '800')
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
    await act(async () => { screen = create(React.createElement(MatchupRow, props as unknown as React.ComponentProps<typeof MatchupRow>)) })
    expect(screen.root.findByProps({ accessibilityLabel: 'Score breakdown for Mine' }).findByType('Text' as React.ElementType).props.children).toBe(expected)
})

it.each([true, false])('centres an empty slot on a single line (compact=%s)', async compact => {
    await act(async () => { screen = create(React.createElement(MatchupRow, { ...rowProps(), oppPlayer: null, compact })) })
    const body = screen.root.findByProps({ accessibilityLabel: 'No starter' })
    expect(body.findAllByType('Text' as React.ElementType)).toHaveLength(1)
    expect(Object.assign({}, ...[body.props.style].flat(Infinity).filter(Boolean)).justifyContent).toBe('center')
})

it('shows a dash until the game starts, then the real score, and highlights live players', async () => {
    const props = { ...rowProps(), myPlayer: rowPlayer('Mine', 'TOR'), oppPlayer: rowPlayer('Theirs', 'OKC'), projections: new Map([['Mine', 42.84], ['Theirs', 18]]) }
    await act(async () => { screen = create(React.createElement(MatchupRow, props)) })
    const scores = () => ['Mine', 'Theirs'].map(name => screen.root.findByProps({ accessibilityLabel: `Score breakdown for ${name}` }).findByType('Text' as React.ElementType))
    expect(scores().map(score => score.props.children)).toEqual(['-', '-'])
    await act(async () => screen.update(React.createElement(MatchupRow, { ...props, liveStats: new Map([['Mine', { didNotPlay: false } as LiveStatLine]]), liveTeams: new Set(['TOR']) })))
    expect(scores().map(score => score.props.children)).toEqual(['0', '-'])
    const highlighted = screen.root.findAll(node => node.type === ('View' as React.ElementType) && [node.props.style].flat(Infinity).some((style: { borderLeftWidth?: number } | null) => style?.borderLeftWidth != null))
    expect(highlighted).toHaveLength(1)
    await act(async () => screen.update(React.createElement(MatchupRow, { ...props, slotType: 'IR' })))
    expect(scores().map(score => score.props.children)).toEqual(['-', '-'])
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
    await act(async () => { screen = create(React.createElement(MatchupRow, { ...unavailableProps(null, true), compact })) })
    const lines = () => screen.root.findAllByProps({ testID: 'matchup-game-line' })
    expect(lines().map(line => line.props.accessibilityLabel)).toEqual(['TOR @ OKC, game time unavailable', 'OKC vs TOR, game time unavailable'])
    expect(lines().map(line => line.findAllByType('Text' as React.ElementType).map(node => node.props.children))).toEqual([['@', 'Time N/A'], ['vs', 'Time N/A']])
    expect(lines().map(line => line.findAllByType('Image' as React.ElementType).map(logo => logo.props.accessibilityLabel))).toEqual([['OKC'], ['TOR']])
    const detailRow = Object.assign({}, ...[lines()[0].parent!.props.style].flat(Infinity).filter(Boolean))
    expect(detailRow.height).toBe(componentTokens.matchupRow.gameLineHeight)
    expect(['Mine', 'Theirs'].map(name => screen.root.findByProps({ accessibilityLabel: `Score breakdown for ${name}` }).findByType('Text' as React.ElementType).props.children)).toEqual(['0', '0'])
})

it('restores a verified live clock after the feed recovers', async () => {
    const props = unavailableProps(null, true)
    await act(async () => { screen = create(React.createElement(MatchupRow, props)) })
    expect(screen.root.findAllByProps({ testID: 'matchup-game-line' }).map(line => line.props.accessibilityLabel)).toEqual(['TOR @ OKC, game time unavailable', 'OKC vs TOR, game time unavailable'])
    await act(async () => screen.update(React.createElement(MatchupRow, { ...props, teamMatchups: liveMatchups('Q1 8:42', false) })))
    expect(screen.root.findAllByProps({ testID: 'matchup-game-line' }).map(line => line.props.accessibilityLabel)).toEqual(['TOR @ OKC Q1 8:42', 'OKC vs TOR Q1 8:42'])
    expect(screen.root.findAllByType('Text' as React.ElementType).filter(node => node.props.children === 'Time N/A')).toHaveLength(0)
})

it('keeps a final game label unchanged', async () => {
    await act(async () => { screen = create(React.createElement(MatchupRow, unavailableProps('Final', false, 'Final'))) })
    expect(screen.root.findAllByProps({ testID: 'matchup-game-line' }).map(line => line.props.accessibilityLabel)).toEqual(['TOR @ OKC Final', 'OKC vs TOR Final'])
    expect(screen.root.findAllByType('Text' as React.ElementType).filter(node => node.props.children === 'Time N/A')).toHaveLength(0)
})

it('keeps a verified period from a healthy partial feed', async () => {
    await act(async () => { screen = create(React.createElement(MatchupRow, unavailableProps('Q2', false, 'Q2'))) })
    expect(screen.root.findAllByProps({ testID: 'matchup-game-line' }).map(line => line.props.accessibilityLabel)).toEqual(['TOR @ OKC Q2', 'OKC vs TOR Q2'])
    expect(screen.root.findAllByType('Text' as React.ElementType).filter(node => node.props.children === 'Time N/A')).toHaveLength(0)
})

it('detects a clock availability change on otherwise identical games', () => {
    const game = { opponent: 'OKC', isHome: true, status: 'InProgress', statusText: 'Q1 8:42', statusLabel: null }
    expect(sameMatchupGame({ ...game, clockUnavailable: true }, { ...game, clockUnavailable: true })).toBe(true)
    expect(sameMatchupGame({ ...game, clockUnavailable: true }, { ...game, clockUnavailable: false })).toBe(false)
})
