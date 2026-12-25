import React from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { MatchupRow } from '@/components/MatchupRow'
import { colors, componentTokens, controlSize, fontFamily, fontSize, fontWeight, layout, spacing, textStyles, typeScale } from '@/constants/tokens'

vi.mock('@/lib/window-dimensions', () => ({ useWindowDimensions: () => ({ width: 402, height: 874 }) }))
vi.mock('react-native', () => ({ Image: 'Image', Platform: { OS: 'web' }, View: 'View', Text: 'Text', StyleSheet: { create: (value: unknown) => value }, useWindowDimensions: () => ({ width: 402, height: 874 }) }))
vi.mock('@/components/Motion', () => ({ LivePulse: 'LivePulse', MotionPressable: 'MotionPressable', MotionView: 'MotionView' }))
vi.mock('@/components/Avatar', () => ({ Avatar: 'Avatar' }))
vi.mock('@/components/Badge', () => ({ InjuryBadge: 'InjuryBadge' }))
vi.mock('@/components/PosTag', () => ({ PosTag: 'PosTag' }))
vi.mock('@/lib/shared/api', () => ({ API_URL: 'http://127.0.0.1:57121/functions/v1/api' }))
vi.mock('@/lib/scoring', () => ({ computeLiveFantasyPoints: () => 0 }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let screen: ReactTestRenderer
afterEach(async () => {
    await act(async () => screen?.unmount())
    vi.unstubAllGlobals()
})

it.each([
    ['Gary Trent Jr.', 'G. Trent', '1629018'],
    ['Jaren Jackson III', 'J. Jackson', 'IOS67'],
    ['Shai Gilgeous-Alexander', 'S. Gilgeou…', null],
    ['Giannis Antetokounmpo', 'G. Antetok…', null],
    ['Kristaps Porzingis', 'K. Porzing…', null],
])('keeps %s identifiable on a phone', async (displayName, expected, nbaId) => {
    await act(async () => {
        screen = create(React.createElement(MatchupRow, {
            myPlayer: { rosterPlayerId: 'roster', playerId: 'player', displayName, position: 'PG', eligiblePositions: ['PG'], nbaTeam: null, injuryStatus: null, nbaId },
            oppPlayer: null, slotType: 'PG', slotIndex: 0,
            playingTeams: new Set<string>(), liveStats: new Map(), liveTeams: new Set<string>(), scoringSettings: {}, teamMatchups: new Map(), compact: true,
        }))
    })
    expect(screen.root.findAllByType('Avatar' as React.ElementType)).toHaveLength(1)
    expect(flatStyle(screen.root.findByProps({ testID: 'matchup-player-avatar' }).props.style)).toMatchObject({ width: 34, height: 34 })
    expect(screen.root.findByType('Avatar' as React.ElementType).props.size).toBe(32)
    expect(screen.root.findByType('Avatar' as React.ElementType).props.uri).toBe(nbaId === '1629018' ? 'http://127.0.0.1:57121/functions/v1/api/players/headshot/1629018' : undefined)
    expect(screen.root.findAllByType('Text' as React.ElementType).some(node => node.props.children === expected)).toBe(true)
    expect(screen.root.findByProps({ accessibilityLabel: `Open ${displayName} player profile` })).toBeTruthy()
})

const rowPlayer = (playerId: string, nbaTeam: string, injuryStatus: string | null = null) => ({ rosterPlayerId: playerId, playerId, displayName: playerId, position: 'PG', eligiblePositions: ['PG'], nbaTeam, injuryStatus, nbaId: null })
const rowProps = () => ({ myPlayer: rowPlayer('Mine', 'TOR', 'DTD'), oppPlayer: rowPlayer('Theirs', 'OKC', 'Out'), slotType: 'PG', slotIndex: 0, playingTeams: new Set(['TOR', 'OKC']), liveStats: new Map(), liveTeams: new Set<string>(), scoringSettings: {}, teamMatchups: new Map([['TOR', { opponent: 'OKC', isHome: false }], ['OKC', { opponent: 'TOR', isHome: true }]]), compact: true })

it('mirrors headshots to the outer edges with scores beside the slot', async () => {
    const props = rowProps()
    await act(async () => { screen = create(React.createElement(MatchupRow, props)) })
    const avatars = screen.root.findAllByType('Avatar' as React.ElementType)
    const playerContents = avatars.map(avatar => avatar.parent!.parent!.parent!.parent!)
    expect(playerContents[0].children.filter(child => typeof child !== 'string').map(child => typeof child === 'string' ? child : child.type)).toEqual([expect.any(Function), 'View'])
    expect(playerContents[1].children.filter(child => typeof child !== 'string').map(child => typeof child === 'string' ? child : child.type)).toEqual(['View', expect.any(Function)])
    expect(playerContents.map(content => flatStyle(content.props.style).flexDirection)).toEqual(['row', 'row'])
    const nameRows = screen.root.findAllByProps({ testID: 'matchup-player-name' }).map(name => name.parent!.children.filter(child => typeof child !== 'string').map(child => typeof child === 'string' ? child : child.type))
    expect(nameRows).toEqual([['InjuryBadge', 'Text', expect.anything()], ['Text', expect.anything(), 'InjuryBadge']])
    const names = screen.root.findAllByProps({ testID: 'matchup-player-name' })
    expect(names).toHaveLength(2)
    expect(names.every(node => node.props.adjustsFontSizeToFit === false && node.props.numberOfLines === 1 && node.props.ellipsizeMode === 'clip')).toBe(true)
    expect(names.every(node => flatStyle(node.props.style).fontSize === typeScale.micro.fontSize)).toBe(true)
    expect(names.every(node => flatStyle(node.props.style).textOverflow === undefined)).toBe(true)
    expect(names.map(name => name.parent!.findAllByType('img' as React.ElementType).map(logo => logo.props.alt))).toEqual([['TOR'], ['OKC']])
    const detail = screen.root.findAllByProps({ testID: 'matchup-game-line' })
    expect(detail.map(line => line.findAllByType('img' as React.ElementType).map(logo => logo.props.alt))).toEqual([['OKC'], ['TOR']])
    expect(Number(flatStyle(names[0].props.style).fontWeight)).toBeGreaterThan(Number(flatStyle(detail[0].findAllByType('Text' as React.ElementType)[0].props.style).fontWeight))
})

const flatStyle = (style: unknown) => Object.assign({}, ...[style].flat(Infinity).filter(Boolean))
it.each([
    [true, 34, 32],
    [false, 34, 32],
])('reserves two fixed lines for game and no-game players at compact=%s', async (compact, frame, size) => {
    const props = rowProps()
    await act(async () => { screen = create(React.createElement(MatchupRow, { ...props, compact, teamMatchups: new Map([['TOR', { opponent: 'OKC', isHome: false }]]) })) })
    const bodies = screen.root.findAllByType('MotionPressable' as React.ElementType).filter(node => String(node.props.accessibilityLabel).startsWith('Open '))
    expect(bodies).toHaveLength(2)
    expect(bodies.map(node => flatStyle(node.props.style).height)).toEqual([56, 56])
    expect(screen.root.findAllByProps({ testID: 'matchup-player-avatar' }).every(node => flatStyle(node.props.style).width === frame)).toBe(true)
    expect(screen.root.findAllByType('Avatar' as React.ElementType).every(node => node.props.size === size)).toBe(true)
    const textColumns = bodies.map(node => node.findByProps({ testID: 'matchup-player-text' }))
    expect(textColumns.map(column => column.children.length)).toEqual([2, 2])
    expect(textColumns.map(column => (column.children as ReactTestInstance[]).map(line => flatStyle(line.props.style).height))).toEqual([[16, 16], [16, 16]])
    const scores = screen.root.findAllByType('MotionPressable' as React.ElementType).filter(node => String(node.props.accessibilityLabel).startsWith('Score breakdown'))
    expect(scores.every(node => flatStyle(node.props.style).justifyContent === 'center')).toBe(true)
})

it.each([true, false])('renders live and position tags only on desktop rows at compact=%s', async compact => {
    const stats = { points: 12, rebounds: 2, assists: 3, steals: 0, blocks: 1, turnovers: 1, threeMade: 2, fgMade: 4,
        fgAttempted: 8, ftMade: 2, ftAttempted: 2, fouls: 3, doubleDouble: false, tripleDouble: false, minutesPlayed: 24, didNotPlay: false }
    await act(async () => {
        screen = create(React.createElement(MatchupRow, {
            ...rowProps(), compact,
            playingTeams: new Set(['TOR', 'OKC']),
            liveTeams: new Set(['TOR', 'OKC']),
            liveStats: new Map([['Mine', stats], ['Theirs', stats]]),
        }))
    })
    const liveTags = screen.root.findAllByProps({ accessibilityLabel: 'Live' })
    const posTags = screen.root.findAllByType('PosTag' as React.ElementType)
    if (compact) {
        expect(liveTags).toHaveLength(0)
        expect(posTags).toHaveLength(0)
    } else {
        expect(liveTags.length).toBeGreaterThan(0)
        expect(posTags.length).toBeGreaterThan(0)
    }
})

it('uses the per-game status label shared by every player instead of recomputing it', async () => {
    const game = { opponent: 'OKC', isHome: false, gameTime: '2026-10-28T23:00:42Z', status: 'InProgress', statusText: 'Q4 1:00', statusLabel: 'Q1 8:42' }
    const mirror = { opponent: 'TOR', isHome: true, gameTime: '2026-10-28T23:00:42Z', status: 'InProgress', statusText: 'Q4 1:00', statusLabel: 'Q1 8:42' }
    await act(async () => { screen = create(React.createElement(MatchupRow, { ...rowProps(), timezone: 'America/Los_Angeles',
        teamMatchups: new Map([['TOR', game], ['OKC', mirror]]),
    })) })
    const lines = screen.root.findAllByProps({ testID: 'matchup-game-line' })
    expect(lines.map(line => line.props.accessibilityLabel)).toEqual(['TOR @ OKC Q1 8:42', 'OKC vs TOR Q1 8:42'])
})

it('uses an empty per-game label when the game reports no clock while in progress', async () => {
    const game = { opponent: 'OKC', isHome: false, gameTime: '2026-10-28T23:00:42Z', status: 'InProgress', statusText: null, statusLabel: null }
    const mirror = { opponent: 'TOR', isHome: true, gameTime: '2026-10-28T23:00:42Z', status: 'InProgress', statusText: null, statusLabel: null }
    await act(async () => { screen = create(React.createElement(MatchupRow, { ...rowProps(), timezone: 'America/Los_Angeles',
        teamMatchups: new Map([['TOR', game], ['OKC', mirror]]),
    })) })
    const lines = screen.root.findAllByProps({ testID: 'matchup-game-line' })
    expect(lines.map(line => line.props.accessibilityLabel)).toEqual(['TOR @ OKC', 'OKC vs TOR'])
})

it('separates matchup rows with the shared border tokens', async () => {
    await act(async () => { screen = create(React.createElement(MatchupRow, rowProps())) })
    const { borderWidth, colors } = await import('@/constants/tokens')
    expect(screen.root.findAllByType('View' as React.ElementType).some(node => JSON.stringify(node.props.style).includes(`"borderBottomColor":"${colors.separator}"`) && JSON.stringify(node.props.style).includes(`"borderBottomWidth":${borderWidth.thin}`))).toBe(true)
})

it('skips a live update when only unrelated rows changed', async () => {
    const { sameMatchupRow, sameMatchupGame, sameLiveStatLine } = await import('@/components/MatchupRow')
    const props = rowProps()
    const stats = { points: 12, rebounds: 2, assists: 3, steals: 0, blocks: 1, turnovers: 1, threeMade: 2, fgMade: 4,
        fgAttempted: 8, ftMade: 2, ftAttempted: 2, fouls: 3, doubleDouble: false, tripleDouble: false, minutesPlayed: 24, didNotPlay: false }
    const base = { ...props, liveStats: new Map([['Mine', stats]]),
        teamMatchups: new Map([['TOR', { opponent: 'OKC', isHome: false, status: 'InProgress', statusText: 'Q1 8:42' }], ['OKC', { opponent: 'TOR', isHome: true, status: 'InProgress', statusText: 'Q1 8:42' }]]) }
    const next = { ...base, liveStats: new Map([['Mine', { ...stats }]]),
        teamMatchups: new Map([['TOR', { opponent: 'OKC', isHome: false, status: 'InProgress', statusText: 'Q1 8:42' }], ['OKC', { opponent: 'TOR', isHome: true, status: 'InProgress', statusText: 'Q1 8:42' }]]) }
    expect(sameMatchupRow(base, next)).toBe(true)
    expect(sameMatchupGame(base.teamMatchups.get('TOR'), next.teamMatchups.get('TOR'))).toBe(true)
    expect(sameLiveStatLine(base.liveStats.get('Mine'), next.liveStats.get('Mine'))).toBe(true)
    expect(sameMatchupRow(base, { ...next, teamMatchups: new Map([['TOR', { opponent: 'OKC', isHome: false, status: 'InProgress', statusText: 'Q1 7:10' }]]) })).toBe(false)
    expect(sameMatchupRow(base, { ...next, liveStats: new Map([['Mine', { ...stats, points: 14 }]]) })).toBe(false)
    expect(sameMatchupRow(base, { ...next, motionDelay: 18 })).toBe(false)
    expect(sameMatchupRow(base, { ...next, compactTextWidth: 79.5 })).toBe(false)
})

it.each([
    ['2026-10-28T23:00:42Z', 'America/Los_Angeles', 'Scheduled', null, ' 4:00 PM'],
    ['2026-10-28T23:00:42Z', 'America/New_York', 'Scheduled', null, ' 7:00 PM'],
    ['2026-10-29T02:30:42Z', 'America/Los_Angeles', 'Scheduled', null, ' 7:30 PM'],
    ['2026-01-28T00:00:42Z', 'America/Los_Angeles', 'Scheduled', null, ' 4:00 PM'],
    ['2026-10-28T23:00:42Z', 'America/Los_Angeles', 'Final', 'Final', ' Final'],
    [null, 'America/Los_Angeles', 'Final', null, ' Final'],
    [null, 'America/Los_Angeles', 'Scheduled', null, ''],
    ['invalid', 'America/Los_Angeles', 'Scheduled', null, ''],
    ['2026-10-28T23:00:42Z', 'America/Los_Angeles', 'InProgress', 'Q3 5:23', ' Q3 5:23'],
    ['2026-10-28T23:00:42Z', 'America/Los_Angeles', 'InProgress', 'Q4 11:42', ' Q4 11:42'],
    ['2026-10-28T23:00:42Z', 'America/Los_Angeles', 'InProgress', 'Q1 12:00', ' Q1 12:00'],
    ['2026-10-28T23:00:42Z', 'America/Los_Angeles', 'InProgress', 'Q3 11:20', ' Q3 11:20'],
    ['2026-10-28T23:00:42Z', 'America/Los_Angeles', 'InProgress', 'Halftime', ' Half'],
    ['2026-10-28T23:00:42Z', 'America/Los_Angeles', 'InProgress', 'OT1 2:00', ' OT 2:00'],
    ['2026-10-28T23:00:42Z', 'America/Los_Angeles', 'InProgress', '2OT 5:00', ' 2OT 5:00'],
    ['2026-10-28T23:00:42Z', 'America/Los_Angeles', 'InProgress', '2OT 2:15', ' 2OT 2:15'],
    ['2026-10-28T23:00:42Z', 'America/Los_Angeles', 'InProgress', 'OT3 0:41', ' 3OT 0:41'],
    ['2026-10-28T19:00:00Z', 'America/Los_Angeles', 'Scheduled', null, ' 12:00 PM'],
])('shows the player team first, then tip time, live period or Final (%s, %s, %s, %s)', async (gameTime, timezone, status, statusText, suffix) => {
    await act(async () => { screen = create(React.createElement(MatchupRow, { ...rowProps(), timezone,
        teamMatchups: new Map([['TOR', { opponent: 'OKC', isHome: false, gameTime, status, statusText }], ['OKC', { opponent: 'TOR', isHome: true, gameTime, status, statusText }]]),
    })) })
    const texts = screen.root.findAllByType('Text' as React.ElementType).map(node => node.props.children)
    const lines = screen.root.findAllByProps({ testID: 'matchup-game-line' })
    expect(lines.map(line => line.props.accessibilityLabel)).toEqual([`TOR @ OKC${suffix}`, `OKC vs TOR${suffix}`])
    expect(lines.every(line => line.findAllByType('img' as React.ElementType).length === 1)).toBe(true)
    expect(lines.every(line => String(line.type) === 'View' && flatStyle(line.props.style).alignItems === 'center')).toBe(true)
    const times = lines.flatMap(line => line.findAllByType('Text' as React.ElementType).filter(node => node.props.children === suffix.trim()))
    expect(times).toHaveLength(suffix ? 2 : 0)
    expect(times.every(time => !time.props.adjustsFontSizeToFit && time.props.minimumFontScale === undefined && time.props.ellipsizeMode === 'clip')).toBe(true)
    expect(times.every(time => flatStyle(time.props.style).fontSize === typeScale.micro.fontSize && flatStyle(time.props.style).fontFamily === fontFamily.displayMedium && flatStyle(time.props.style).fontWeight === fontWeight.regular && flatStyle(time.props.style).fontVariant?.[0] === 'tabular-nums' && flatStyle(time.props.style).flexShrink === 0)).toBe(true)
    expect(times.every(time => flatStyle(time.props.style).textOverflow === undefined)).toBe(true)
    expect(texts.join(' ')).not.toMatch(/Age |Yr /)
})

it('keeps the non-compact game line at the caption size', async () => {
    const game = { opponent: 'OKC', isHome: false, status: 'InProgress', statusText: 'Q3 11:20' }
    const mirror = { ...game, opponent: 'TOR', isHome: true }
    await act(async () => { screen = create(React.createElement(MatchupRow, { ...rowProps(), compact: false, teamMatchups: new Map([['TOR', game], ['OKC', mirror]]) })) })
    const times = screen.root.findAllByProps({ testID: 'matchup-game-line' }).flatMap(line => line.findAllByType('Text' as React.ElementType).filter(node => node.props.children === 'Q3 11:20'))
    expect(times).toHaveLength(2)
    expect(times.every(time => flatStyle(time.props.style).fontSize === typeScale.caption.fontSize)).toBe(true)
    expect(times.every(time => !time.props.adjustsFontSizeToFit && time.props.ellipsizeMode === 'tail')).toBe(true)
    expect(times.every(time => flatStyle(time.props.style).textOverflow === undefined)).toBe(true)
    const names = screen.root.findAllByProps({ testID: 'matchup-player-name' })
    expect(names.every(name => name.props.adjustsFontSizeToFit === true && name.props.ellipsizeMode === 'clip')).toBe(true)
    expect(names.every(name => flatStyle(name.props.style).fontSize === typeScale.small.fontSize)).toBe(true)
})

it('lays out compact rows with the shared compact tokens', async () => {
    expect(componentTokens.matchupRow).toMatchObject({
        compactSlotWidth: controlSize.minTouch,
        compactScoreTargetWidth: controlSize.minTouch,
        compactScoreWidth: 24,
        compactScoreGap: spacing.xs,
        compactScoreHitInset: spacing.lg,
        compactScoreTextInset: spacing.none,
        compactGap: 0,
        compactAvatarGap: spacing.xxs,
        compactGameLogo: 14,
        compactGameLineGap: 2,
        compactPaddingHorizontal: spacing.md,
    })
    expect(componentTokens.matchupRow.compactScoreTargetWidth).toBe(44)
    expect(componentTokens.matchupRow.compactScoreHitInset).toBe(12)
    expect(componentTokens.matchupRow.compactScoreTextInset).toBe(0)
    expect(componentTokens.matchupRow.compactScoreWidth + componentTokens.matchupRow.compactScoreHitInset).toBe(36)
    expect('compactScoreInset' in componentTokens.matchupRow).toBe(false)
    expect('compactNarrowWidth' in componentTokens.matchupRow).toBe(false)
    expect('compactAvatar' in componentTokens.matchupRow).toBe(false)
    await act(async () => { screen = create(React.createElement(MatchupRow, rowProps())) })
    const row = screen.root.findByType('MotionView' as React.ElementType).children[0] as ReactTestInstance
    expect(flatStyle(row.props.style)).toMatchObject({ gap: 0, paddingVertical: 0 })
    const sides = (row.children as ReactTestInstance[]).filter(child => typeof child !== 'string')
    expect(flatStyle(sides[0].props.style)).toMatchObject({ paddingLeft: 8, paddingRight: 4 })
    expect(flatStyle(sides[2].props.style)).toMatchObject({ paddingLeft: 4, paddingRight: 8 })
    const chip = screen.root.findAllByType('View' as React.ElementType).find(node => String(node.props.accessibilityLabel).startsWith('PG slot'))
    expect(flatStyle(chip!.props.style)).toMatchObject({ width: 44, height: 44 })
    expect(chip!.props.pointerEvents).toBe('box-none')
    const chipText = chip!.findAllByType('Text' as React.ElementType).find(node => node.props.children === 'PG')
    expect(typeof chipText!.props.onClick).toBe('function')
    expect(chipText!.props.onPress).toBeUndefined()
    expect(chipText!.props.accessibilityRole).not.toBe('button')
    const scores = screen.root.findAllByType('MotionPressable' as React.ElementType).filter(node => String(node.props.accessibilityLabel).startsWith('Score breakdown'))
    expect(scores.every(node => flatStyle(node.props.style).width === 44)).toBe(true)
    expect(scores.every(node => flatStyle(node.props.style).minHeight === 44)).toBe(true)
    expect(scores.every(node => flatStyle(node.props.style).alignSelf === 'stretch')).toBe(true)
    expect(scores.every(node => flatStyle(node.props.style).zIndex === 1)).toBe(true)
    expect(flatStyle(scores[0].props.style)).toMatchObject({ alignItems: 'flex-end', marginRight: -12, paddingRight: 12, marginLeft: 0 })
    expect(flatStyle(scores[0].props.style).paddingLeft).toBeUndefined()
    expect(flatStyle(scores[1].props.style)).toMatchObject({ alignItems: 'flex-start', marginLeft: -12, paddingLeft: 12, marginRight: 0 })
    expect(flatStyle(scores[1].props.style).paddingRight).toBeUndefined()
    const avatars = screen.root.findAllByType('Avatar' as React.ElementType)
    expect(avatars.every(avatar => avatar.props.size === 32)).toBe(true)
    const frames = screen.root.findAllByProps({ testID: 'matchup-player-avatar' })
    expect(frames.every(frame => flatStyle(frame.props.style).width === 34 && flatStyle(frame.props.style).height === 34)).toBe(true)
    const playerContents = avatars.map(avatar => avatar.parent!.parent!.parent!.parent!)
    expect(playerContents.every(content => flatStyle(content.props.style).flexDirection === 'row'
        && flatStyle(content.props.style).alignItems === 'center'
        && flatStyle(content.props.style).gap === componentTokens.matchupRow.compactAvatarGap)).toBe(true)
    expect(playerContents.map(content => flatStyle(content.props.style).justifyContent)).toEqual(['flex-start', 'flex-end'])
    const textColumns = screen.root.findAllByProps({ testID: 'matchup-player-text' })
    expect(textColumns.map(column => column.children.length)).toEqual([2, 2])
    const nameRows = screen.root.findAllByProps({ testID: 'matchup-player-name' }).map(name => flatStyle(name.parent!.props.style))
    expect(nameRows.every(row => row.height === textStyles.rowTitle.lineHeight && row.gap === componentTokens.matchupRow.compactAvatarGap)).toBe(true)
    expect(nameRows[0].paddingRight).toBeUndefined()
    expect(nameRows[1].paddingLeft).toBeUndefined()
    const detailRows = textColumns.map(text => (text.children as ReactTestInstance[])[1])
    expect(detailRows.every(row => flatStyle(row.props.style).height === componentTokens.matchupRow.gameLineHeight)).toBe(true)
    const gameLines = screen.root.findAllByProps({ testID: 'matchup-game-line' }).map(line => flatStyle(line.props.style))
    expect(gameLines.every(line => line.gap === componentTokens.matchupRow.compactGameLineGap)).toBe(true)
    expect(screen.root.findAllByType('img' as React.ElementType).every(logo => flatStyle(logo.props.style).width === 14)).toBe(true)
})

it.each([
    [true, 34, 32],
    [false, 34, 32],
])('keeps the full portrait at compact=%s', async (compact, frame, size) => {
    await act(async () => { screen = create(React.createElement(MatchupRow, { ...rowProps(), compact })) })
    expect(screen.root.findAllByProps({ testID: 'matchup-player-avatar' }).every(node => flatStyle(node.props.style).width === frame && flatStyle(node.props.style).height === frame)).toBe(true)
    expect(screen.root.findAllByType('Avatar' as React.ElementType).every(node => node.props.size === size)).toBe(true)
})

it('uses eight-pixel outer padding on every compact side', async () => {
    await act(async () => { screen = create(React.createElement(MatchupRow, rowProps())) })
    const row = screen.root.findByType('MotionView' as React.ElementType).children[0] as ReactTestInstance
    const sides = (row.children as ReactTestInstance[]).filter(child => typeof child !== 'string')
    expect(flatStyle(sides[0].props.style)).toMatchObject({ paddingLeft: 8, paddingRight: 4 })
    expect(flatStyle(sides[2].props.style)).toMatchObject({ paddingLeft: 4, paddingRight: 8 })
    await act(async () => screen.update(React.createElement(MatchupRow, { ...rowProps(), myPlayer: null, oppPlayer: null })))
    const emptySides = ((screen.root.findByType('MotionView' as React.ElementType).children[0] as ReactTestInstance).children as ReactTestInstance[]).filter(child => typeof child !== 'string')
    expect(flatStyle(emptySides[0].props.style)).toMatchObject({ paddingLeft: 8, paddingRight: 4 })
    expect(flatStyle(emptySides[2].props.style)).toMatchObject({ paddingLeft: 4, paddingRight: 8 })
})

it.each([375, 390])('keeps compact score targets clear of player text and the slot chip at %spx', async viewport => {
    const { compactSlotWidth, compactScoreTargetWidth, compactScoreGap, compactScoreHitInset, compactScoreTextInset, compactPaddingHorizontal, compactAvatarGap, compactGameLogo, compactGameLineGap } = componentTokens.matchupRow
    const avatarFrame = 34
    const rowWidth = viewport - 2 * layout.pagePadX.compact
    expect(layout.pagePadX.compact).toBe(12)
    expect(rowWidth).toBe(viewport - 24)
    const scoreFootprint = compactScoreTargetWidth - compactScoreHitInset - compactScoreTextInset
    const sideWidth = (rowWidth - compactSlotWidth) / 2
    const blockWidth = sideWidth - compactPaddingHorizontal - compactScoreGap - scoreFootprint
    const chipLeft = rowWidth / 2 - compactSlotWidth / 2
    const chipRight = rowWidth / 2 + compactSlotWidth / 2
    const leftBlockLeft = compactPaddingHorizontal
    const leftBlockRight = leftBlockLeft + blockWidth
    const rightBlockLeft = rowWidth - compactPaddingHorizontal - blockWidth
    const rightBlockRight = rowWidth - compactPaddingHorizontal
    const leftScoreLeft = leftBlockRight - compactScoreTextInset
    const leftScoreRight = leftScoreLeft + compactScoreTargetWidth
    const rightScoreLeft = rightBlockLeft + compactScoreTextInset - compactScoreTargetWidth
    const rightScoreRight = rightBlockLeft + compactScoreTextInset
    const hitWidth = compactScoreTargetWidth
    expect(scoreFootprint + compactScoreHitInset + compactScoreTextInset).toBe(hitWidth)
    expect(leftScoreRight - leftScoreLeft).toBe(hitWidth)
    expect(rightScoreRight - rightScoreLeft).toBe(hitWidth)
    expect(hitWidth).toBe(44)
    expect(controlSize.minTouch + spacing.lg).toBe(56)
    expect(hitWidth * (controlSize.minTouch + spacing.lg)).toBeGreaterThan(controlSize.minTouch * controlSize.minTouch)
    expect(leftScoreLeft).toBe(leftBlockRight)
    expect(leftScoreRight).toBeGreaterThan(chipLeft)
    expect(rightScoreLeft).toBeLessThan(chipRight)
    expect(rightScoreRight).toBe(rightBlockLeft)
    expect(rightBlockRight - rightBlockLeft).toBeGreaterThan(0)
    expect(compactAvatarGap).toBe(spacing.xxs)
    expect(avatarFrame).toBe(34)
    expect(leftBlockRight - leftBlockLeft).toBeCloseTo(viewport === 375 ? 109.5 : 117)
    const playerText = leftBlockRight - leftBlockLeft - avatarFrame - compactAvatarGap
    expect(playerText).toBeCloseTo(viewport === 375 ? 73.5 : 81)
    expect(playerText).toBeGreaterThanOrEqual(viewport === 375 ? 73.5 : 81)
    expect(compactGameLogo).toBe(14)
    expect(compactGameLineGap).toBe(2)
    const nameWidth = playerText - compactAvatarGap - compactGameLogo
    expect(nameWidth).toBeCloseTo(viewport === 375 ? 57.5 : 65)
    expect(nameWidth).toBeGreaterThanOrEqual(viewport === 375 ? 57.5 : 65)
    expect(layout.pagePadX.compact + compactPaddingHorizontal).toBe(20)
    const measuredGameLines = [70.48, 70, 67.58, 70.28]
    const widestGameLine = Math.max(...measuredGameLines)
    expect(widestGameLine).toBeLessThanOrEqual(playerText)
    expect(leftScoreRight - compactScoreHitInset).toBe(chipLeft - compactScoreGap)
    expect(rightScoreLeft + compactScoreHitInset).toBe(chipRight + compactScoreGap)
    const utilWidth = 26.88
    const utilLeft = chipLeft + (compactSlotWidth - utilWidth) / 2
    expect(utilWidth).toBeLessThan(compactSlotWidth)
    expect(leftScoreRight).toBeLessThan(utilLeft)
    expect(utilLeft - leftScoreRight).toBeGreaterThan(0)
    expect(rightScoreLeft - (chipRight - (compactSlotWidth - utilWidth) / 2)).toBeGreaterThan(0)
    expect(utilLeft - leftScoreRight).toBeCloseTo(0.56)
    expect(rightScoreLeft - (chipRight - (compactSlotWidth - utilWidth) / 2)).toBeCloseTo(0.56)
    expect(compactScoreGap + (compactSlotWidth - utilWidth) / 2).toBeGreaterThan(spacing.sm)
})

it('keeps compact live accents flush to the outer edge and the slot chip', async () => {
    await act(async () => { screen = create(React.createElement(MatchupRow, { ...rowProps(), liveTeams: new Set(['TOR', 'OKC']) })) })
    const views = screen.root.findAllByType('View' as React.ElementType).map(node => flatStyle(node.props.style))
    const left = views.find(style => style.borderLeftWidth === 3 && style.paddingLeft === 5)
    const right = views.find(style => style.borderRightWidth === 3 && style.paddingRight === 5)
    expect(left).toMatchObject({ paddingLeft: 5, paddingRight: 4, marginRight: 0 })
    expect(left?.marginLeft).toBeUndefined()
    expect(right).toMatchObject({ paddingRight: 5, paddingLeft: 4, marginLeft: 0 })
    expect(right?.marginRight).toBeUndefined()
})

it('marks a last-known period during an outage', async () => {
    const game = { opponent: 'OKC', isHome: false, status: 'InProgress', statusText: 'Q1 8:42', statusLabel: null, clockUnavailable: true, lastKnownPeriod: 'Q1' }
    const mirror = { ...game, opponent: 'TOR', isHome: true }
    await act(async () => { screen = create(React.createElement(MatchupRow, { ...rowProps(), teamMatchups: new Map([['TOR', game], ['OKC', mirror]]) })) })
    const lines = screen.root.findAllByProps({ testID: 'matchup-game-line' })
    expect(lines.map(line => line.props.accessibilityLabel)).toEqual(['TOR @ OKC, last known Q1, live time unavailable', 'OKC vs TOR, last known Q1, live time unavailable'])
    expect(lines.map(line => line.findAllByType('Text' as React.ElementType).map(node => node.props.children))).toEqual([['@', 'Last Q1'], ['vs', 'Last Q1']])
    const suffix = lines[0].findAllByType('Text' as React.ElementType).at(-1)!
    expect(flatStyle(suffix.props.style)).toMatchObject({ color: colors.textSecondary, fontFamily: fontFamily.displayMedium, fontWeight: fontWeight.regular })
})

it('names a last-known halftime in full on the accessible label', async () => {
    const game = { opponent: 'OKC', isHome: false, status: 'InProgress', statusText: 'Halftime', statusLabel: null, clockUnavailable: true, lastKnownPeriod: 'Half' }
    const mirror = { ...game, opponent: 'TOR', isHome: true }
    await act(async () => { screen = create(React.createElement(MatchupRow, { ...rowProps(), teamMatchups: new Map([['TOR', game], ['OKC', mirror]]) })) })
    const lines = screen.root.findAllByProps({ testID: 'matchup-game-line' })
    expect(lines.map(line => line.props.accessibilityLabel)).toEqual(['TOR @ OKC, last known Halftime, live time unavailable', 'OKC vs TOR, last known Halftime, live time unavailable'])
    expect(lines.map(line => line.findAllByType('Text' as React.ElementType).map(node => node.props.children))).toEqual([['@', 'Last Half'], ['vs', 'Last Half']])
})

it('keeps an unavailable outage clock at the phone size without shrinking', async () => {
    const game = { opponent: 'OKC', isHome: false, status: 'InProgress', statusLabel: null, clockUnavailable: true, lastKnownPeriod: null }
    const mirror = { ...game, opponent: 'TOR', isHome: true }
    await act(async () => { screen = create(React.createElement(MatchupRow, { ...rowProps(), teamMatchups: new Map([['TOR', game], ['OKC', mirror]]) })) })
    const lines = screen.root.findAllByProps({ testID: 'matchup-game-line' })
    expect(lines.map(line => line.props.accessibilityLabel)).toEqual(['TOR @ OKC, game time unavailable', 'OKC vs TOR, game time unavailable'])
    const clocks = screen.root.findAllByProps({ testID: 'matchup-game-clock' })
    expect(clocks.map(clock => clock.props.children)).toEqual(['Time N/A', 'Time N/A'])
    expect(clocks.every(clock => !clock.props.adjustsFontSizeToFit && flatStyle(clock.props.style).fontSize === typeScale.micro.fontSize)).toBe(true)
})

it('keeps the compact joiner and the full clock visible on both sides', async () => {
    const game = { opponent: 'OKC', isHome: false, status: 'InProgress', statusText: '2OT 5:00' }
    const mirror = { ...game, opponent: 'TOR', isHome: true }
    await act(async () => { screen = create(React.createElement(MatchupRow, { ...rowProps(), teamMatchups: new Map([['TOR', game], ['OKC', mirror]]) })) })
    const lines = screen.root.findAllByProps({ testID: 'matchup-game-line' })
    expect(lines.map(line => line.props.accessibilityLabel)).toEqual(['TOR @ OKC 2OT 5:00', 'OKC vs TOR 2OT 5:00'])
    const joiners = screen.root.findAllByProps({ testID: 'matchup-game-joiner' })
    expect(joiners.map(node => node.props.children)).toEqual(['@', 'vs'])
    expect(joiners.every(node => flatStyle(node.props.style).display === undefined)).toBe(true)
    const clocks = screen.root.findAllByProps({ testID: 'matchup-game-clock' })
    expect(clocks.map(node => node.props.children)).toEqual(['2OT 5:00', '2OT 5:00'])
    expect(clocks.every(node => node.props.ellipsizeMode === 'clip' && flatStyle(node.props.style).fontSize === typeScale.micro.fontSize)).toBe(true)
    expect(lines.map(line => [flatStyle(line.props.style).justifyContent, ...line.findAllByType('Text' as React.ElementType).map(node => node.props.children)])).toEqual([
        ['flex-start', '@', '2OT 5:00'],
        ['flex-end', 'vs', '2OT 5:00'],
    ])
})

it('keeps the compact home/away marker at its original weight and the clock at the phone size', async () => {
    const game = { opponent: 'OKC', isHome: false, gameTime: '2026-10-28T23:00:42Z', status: 'InProgress', statusText: 'Q1 8:42', statusLabel: 'Q1 8:42' }
    const mirror = { ...game, opponent: 'TOR', isHome: true }
    await act(async () => { screen = create(React.createElement(MatchupRow, { ...rowProps(), teamMatchups: new Map([['TOR', game], ['OKC', mirror]]) })) })
    const joiners = screen.root.findAllByProps({ testID: 'matchup-game-joiner' })
    expect(joiners.map(node => node.props.children)).toEqual(['@', 'vs'])
    expect(joiners.every(node => {
        const style = flatStyle(node.props.style)
        return style.fontSize === fontSize.xs && style.lineHeight === typeScale.caption.lineHeight && style.fontWeight === fontWeight.semibold && style.fontFamily === undefined
    })).toBe(true)
    const clocks = screen.root.findAllByProps({ testID: 'matchup-game-clock' })
    expect(clocks.map(node => node.props.children)).toEqual(['Q1 8:42', 'Q1 8:42'])
    expect(clocks.every(node => {
        const style = flatStyle(node.props.style)
        return style.fontSize === typeScale.micro.fontSize && style.lineHeight === typeScale.micro.lineHeight && style.fontFamily === fontFamily.displayMedium && style.fontWeight === fontWeight.regular
    })).toBe(true)
})

it('keeps the compact marker weight and clock size while the game is live', async () => {
    const game = { opponent: 'OKC', isHome: false, gameTime: '2026-10-28T23:00:42Z', status: 'InProgress', statusText: 'Q1 8:42', statusLabel: 'Q1 8:42' }
    const mirror = { ...game, opponent: 'TOR', isHome: true }
    await act(async () => { screen = create(React.createElement(MatchupRow, { ...rowProps(), liveTeams: new Set(['TOR', 'OKC']), teamMatchups: new Map([['TOR', game], ['OKC', mirror]]) })) })
    const joiners = screen.root.findAllByProps({ testID: 'matchup-game-joiner' })
    expect(joiners.every(node => {
        const style = flatStyle(node.props.style)
        return style.fontSize === fontSize.xs && style.fontWeight === fontWeight.semibold && style.color === colors.primaryDark
    })).toBe(true)
    const clocks = screen.root.findAllByProps({ testID: 'matchup-game-clock' })
    expect(clocks.every(node => {
        const style = flatStyle(node.props.style)
        return style.fontSize === typeScale.micro.fontSize && style.fontFamily === fontFamily.displayMedium && style.fontWeight === fontWeight.regular && style.color === colors.primaryDark
    })).toBe(true)
})

it('shows the own team logo beside the name when the player has no game today', async () => {
    await act(async () => { screen = create(React.createElement(MatchupRow, { ...rowProps(), playingTeams: new Set<string>(), teamMatchups: new Map<string, { opponent: string; isHome: boolean }>() })) })
    expect(screen.root.findAllByProps({ testID: 'matchup-game-line' })).toHaveLength(0)
    const texts = screen.root.findAllByProps({ testID: 'matchup-player-text' })
    expect(texts.map(text => text.children.length)).toEqual([1, 1])
    const nameRows = screen.root.findAllByProps({ testID: 'matchup-player-name' }).map(name => name.parent!)
    expect(nameRows.map(row => row.findAllByType('img' as React.ElementType).map(logo => logo.props.alt))).toEqual([['TOR'], ['OKC']])
    expect(nameRows.every(row => flatStyle(row.props.style).height === textStyles.rowTitle.lineHeight)).toBe(true)
})

it('detects a last-known period change on otherwise identical games', async () => {
    const { sameMatchupGame } = await import('@/components/MatchupRow')
    const game = { opponent: 'OKC', isHome: true, status: 'InProgress', statusLabel: null, clockUnavailable: true, lastKnownPeriod: 'Q1' }
    expect(sameMatchupGame(game, { ...game })).toBe(true)
    expect(sameMatchupGame(game, { ...game, lastKnownPeriod: 'Q2' })).toBe(false)
    expect(sameMatchupGame(game, { ...game, lastKnownPeriod: null })).toBe(false)
})

it.each([
    ['Q1 11:34', 'Q1'], ['q4 0:00.0', 'Q4'], ['End of 2nd Qtr', 'Q2'], ['End Q3', 'Q3'], ['Half', 'Half'], ['Halftime', 'Half'],
    ['OT 2:00', 'OT'], ['OT1 2:00', 'OT'], ['OT2 1:04', '2OT'], ['2OT 1:04', '2OT'], ['3OT', '3OT'],
    ['Final', null], ['', null], [null, null], ['7:00 pm ET', null],
])('reads the live period from %s', async (text, expected) => {
    const { gamePeriodLabel } = await import('@/components/MatchupRow')
    expect(gamePeriodLabel(text)).toBe(expected)
})
