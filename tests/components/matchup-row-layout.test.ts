// @vitest-environment happy-dom
import React from 'react'
import { act, render, type RenderResult } from '@testing-library/react'
import { elements, findAllByTestId, findByLabel, findByTestId, isOneLine, labelOf, textHosts } from '@/tests/helpers/dom-tree'
import { findAllMocks, findMock } from '@/tests/helpers/mock-host'
import { afterEach, expect, it, vi } from 'vitest'
import { MatchupRow } from '@/components/MatchupRow'
import { componentTokens, controlSize, layout, spacing } from '@/constants/tokens'

vi.mock('@/lib/window-dimensions', () => ({ useWindowDimensions: () => ({ width: 402, height: 874 }) }))
vi.mock('@/components/Motion', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ LivePulse: mockHost('LivePulse'), PressButton: mockHost('PressButton'), MotionView: mockHost('MotionView') }) })
vi.mock('@/components/Avatar', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Avatar: mockHost('Avatar') }) })
vi.mock('@/components/Badge', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ InjuryBadge: mockHost('InjuryBadge') }) })
vi.mock('@/components/PosTag', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ PosTag: mockHost('PosTag') }) })
vi.mock('@/lib/shared/api', () => ({ API_URL: 'http://127.0.0.1:57121/functions/v1/api' }))
vi.mock('@/lib/scoring', () => ({ computeLiveFantasyPoints: () => 0 }))

// The row's layout lives in MatchupRow.module.css, so these tests name the classes each part takes; tools/parity/cases/Matchup.tsx
// compares the drawn rows with production.
const classes = (node: HTMLElement) => String(node.className ?? '').split(' ')
const texts = (node: HTMLElement) => textHosts(node).map(text => text.textContent)

let screen: RenderResult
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
        screen = render(React.createElement(MatchupRow, {
            myPlayer: { rosterPlayerId: 'roster', playerId: 'player', displayName, position: 'PG', eligiblePositions: ['PG'], nbaTeam: null, injuryStatus: null, nbaId },
            oppPlayer: null, slotType: 'PG', slotIndex: 0,
            playingTeams: new Set<string>(), liveStats: new Map(), liveTeams: new Set<string>(), scoringSettings: {}, teamMatchups: new Map(), compact: true,
        }))
    })
    expect(findAllMocks(screen.baseElement, 'Avatar')).toHaveLength(1)
    expect(findByTestId(screen.baseElement, 'matchup-player-avatar').props.style).toMatchObject({ width: 34, height: 34 })
    expect(findMock(screen.baseElement, 'Avatar').props.size).toBe(32)
    expect(findMock(screen.baseElement, 'Avatar').props.uri).toBe(nbaId === '1629018' ? 'http://127.0.0.1:57121/functions/v1/api/players/headshot/1629018' : undefined)
    expect(texts(screen.baseElement)).toContain(expected)
    expect(findByLabel(screen.baseElement, `Open ${displayName} player profile`)).toBeTruthy()
})

const rowPlayer = (playerId: string, nbaTeam: string, injuryStatus: string | null = null) => ({ rosterPlayerId: playerId, playerId, displayName: playerId, position: 'PG', eligiblePositions: ['PG'], nbaTeam, injuryStatus, nbaId: null })
const rowProps = () => ({ myPlayer: rowPlayer('Mine', 'TOR', 'DTD'), oppPlayer: rowPlayer('Theirs', 'OKC', 'Out'), slotType: 'PG', slotIndex: 0, playingTeams: new Set(['TOR', 'OKC']), liveStats: new Map(), liveTeams: new Set<string>(), scoringSettings: {}, teamMatchups: new Map([['TOR', { opponent: 'OKC', isHome: false }], ['OKC', { opponent: 'TOR', isHome: true }]]), compact: true })

it('mirrors headshots to the outer edges with scores beside the slot', async () => {
    const props = rowProps()
    await act(async () => { screen = render(React.createElement(MatchupRow, props)) })
    const avatars = findAllMocks(screen.baseElement, 'Avatar')
    const playerContents = avatars.map(avatar => avatar.parentElement!.parentElement!.parentElement!.parentElement!)
    expect(playerContents[0].children.filter(child => typeof child !== 'string').map(child => typeof child === 'string' ? child : child.type)).toEqual([expect.any(Function), 'div'])
    expect(playerContents[1].children.filter(child => typeof child !== 'string').map(child => typeof child === 'string' ? child : child.type)).toEqual(['div', expect.any(Function)])
    expect(playerContents.every(content => classes(content).includes('playerContent'))).toBe(true)
    const nameRows = findAllByTestId(screen.baseElement, 'matchup-player-name').map(name => name.parentElement!.children.filter(child => typeof child !== 'string').map(child => typeof child === 'string' ? child : child.type))
    expect(nameRows).toEqual([['InjuryBadge', 'span', expect.anything()], ['span', expect.anything(), 'InjuryBadge']])
    const names = findAllByTestId(screen.baseElement, 'matchup-player-name')
    expect(names).toHaveLength(2)
    // sideName clips one line; sideNameCompact sets the micro size.
    expect(names.every(node => isOneLine(node) && classes(node).includes('sideName') && classes(node).includes('sideNameCompact'))).toBe(true)
    expect(names.every(node => node.props.style === undefined)).toBe(true)
    expect(names.map(name => [...name.parentElement!.querySelectorAll<HTMLElement>('img')].map(logo => logo.getAttribute('alt')))).toEqual([['TOR'], ['OKC']])
    const detail = findAllByTestId(screen.baseElement, 'matchup-game-line')
    expect(detail.map(line => [...line.querySelectorAll<HTMLElement>('img')].map(logo => logo.getAttribute('alt')))).toEqual([['OKC'], ['TOR']])
    // The name is bold (sideName) and the game joiner semibold (gameText).
    expect(classes(textHosts(detail[0])[0])).toEqual(expect.arrayContaining(['sideMeta', 'gameText']))
    expect(classes(textHosts(detail[0])[0])).not.toContain('sideName')
})

const flatStyle = (style: unknown) => Object.assign({}, ...[style].flat(Infinity).filter(Boolean))
it.each([
    [true, 34, 32],
    [false, 34, 32],
])('reserves two fixed lines for game and no-game players at compact=%s', async (compact, frame, size) => {
    const props = rowProps()
    await act(async () => { screen = render(React.createElement(MatchupRow, { ...props, compact, teamMatchups: new Map([['TOR', { opponent: 'OKC', isHome: false }]]) })) })
    const bodies = findAllMocks(screen.baseElement, 'PressButton').filter(node => String(node.props['aria-label']).startsWith('Open '))
    expect(bodies).toHaveLength(2)
    // playerBlock is the matchup row height, 56.
    expect(componentTokens.matchupRow.rowHeight).toBe(56)
    expect(bodies.every(node => classes(node).includes('playerBlock'))).toBe(true)
    expect(findAllByTestId(screen.baseElement, 'matchup-player-avatar').every(node => flatStyle(node.props.style).width === frame)).toBe(true)
    expect(findAllMocks(screen.baseElement, 'Avatar').every(node => node.props.size === size)).toBe(true)
    const textColumns = bodies.map(node => findByTestId(node, 'matchup-player-text'))
    expect(textColumns.map(column => column.children.length)).toEqual([2, 2])
    // nameRowBesideAvatar and detailRow are each 16 tall.
    expect(componentTokens.matchupRow.gameLineHeight).toBe(16)
    expect(textColumns.map(column => (column.children as HTMLElement[]).map(line => classes(line).includes('nameRowBesideAvatar') ? 'name' : classes(line).includes('detailRow') ? 'detail' : null)))
        .toEqual([['name', 'detail'], ['name', 'detail']])
    const scores = findAllMocks(screen.baseElement, 'PressButton').filter(node => String(node.props['aria-label']).startsWith('Score breakdown'))
    expect(scores.every(node => classes(node).includes('scoreTarget'))).toBe(true)
})

it.each([true, false])('renders live and position tags only on desktop rows at compact=%s', async compact => {
    const stats = { points: 12, rebounds: 2, assists: 3, steals: 0, blocks: 1, turnovers: 1, threeMade: 2, fgMade: 4,
        fgAttempted: 8, ftMade: 2, ftAttempted: 2, fouls: 3, doubleDouble: false, tripleDouble: false, minutesPlayed: 24, didNotPlay: false }
    await act(async () => {
        screen = render(React.createElement(MatchupRow, {
            ...rowProps(), compact,
            playingTeams: new Set(['TOR', 'OKC']),
            liveTeams: new Set(['TOR', 'OKC']),
            liveStats: new Map([['Mine', stats], ['Theirs', stats]]),
        }))
    })
    const liveTags = elements(screen.baseElement).filter(node => labelOf(node) === 'Live')
    const posTags = findAllMocks(screen.baseElement, 'PosTag')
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
    await act(async () => { screen = render(React.createElement(MatchupRow, { ...rowProps(), timezone: 'America/Los_Angeles',
        teamMatchups: new Map([['TOR', game], ['OKC', mirror]]),
    })) })
    const lines = findAllByTestId(screen.baseElement, 'matchup-game-line')
    expect(lines.map(labelOf)).toEqual(['TOR @ OKC Q1 8:42', 'OKC vs TOR Q1 8:42'])
})

it('uses an empty per-game label when the game reports no clock while in progress', async () => {
    const game = { opponent: 'OKC', isHome: false, gameTime: '2026-10-28T23:00:42Z', status: 'InProgress', statusText: null, statusLabel: null }
    const mirror = { opponent: 'TOR', isHome: true, gameTime: '2026-10-28T23:00:42Z', status: 'InProgress', statusText: null, statusLabel: null }
    await act(async () => { screen = render(React.createElement(MatchupRow, { ...rowProps(), timezone: 'America/Los_Angeles',
        teamMatchups: new Map([['TOR', game], ['OKC', mirror]]),
    })) })
    const lines = findAllByTestId(screen.baseElement, 'matchup-game-line')
    expect(lines.map(labelOf)).toEqual(['TOR @ OKC', 'OKC vs TOR'])
})

it('separates matchup rows with the shared border tokens', async () => {
    await act(async () => { screen = render(React.createElement(MatchupRow, rowProps())) })
    // matchupRow draws the thin separator border.
    expect(elements(screen.baseElement).filter(node => node.tagName === 'DIV' && classes(node).includes('matchupRow'))).toHaveLength(1)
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
    await act(async () => { screen = render(React.createElement(MatchupRow, { ...rowProps(), timezone,
        teamMatchups: new Map([['TOR', { opponent: 'OKC', isHome: false, gameTime, status, statusText }], ['OKC', { opponent: 'TOR', isHome: true, gameTime, status, statusText }]]),
    })) })
    const shown = texts(screen.baseElement)
    const lines = findAllByTestId(screen.baseElement, 'matchup-game-line')
    expect(lines.map(labelOf)).toEqual([`TOR @ OKC${suffix}`, `OKC vs TOR${suffix}`])
    expect(lines.every(line => [...line.querySelectorAll<HTMLElement>('img')].length === 1)).toBe(true)
    expect(lines.every(line => line.type === 'div' && classes(line).includes('gameLine'))).toBe(true)
    const times = lines.flatMap(line => textHosts(line).filter(node => node.textContent === suffix.trim()))
    expect(times).toHaveLength(suffix ? 2 : 0)
    // A compact clock: micro (sideMetaCompact), medium display face at regular weight that clips (compactGameText), tabular (gameSuffix), fixed width (gameSuffixCompact).
    expect(times.every(time => isOneLine(time) && ['sideMetaCompact', 'compactGameText', 'gameSuffix', 'gameSuffixCompact'].every(name => classes(time).includes(name)))).toBe(true)
    expect(times.every(time => time.props.style === undefined)).toBe(true)
    expect(shown.join(' ')).not.toMatch(/Age |Yr /)
})

it('keeps the non-compact game line at the caption size', async () => {
    const game = { opponent: 'OKC', isHome: false, status: 'InProgress', statusText: 'Q3 11:20' }
    const mirror = { ...game, opponent: 'TOR', isHome: true }
    await act(async () => { screen = render(React.createElement(MatchupRow, { ...rowProps(), compact: false, teamMatchups: new Map([['TOR', game], ['OKC', mirror]]) })) })
    const times = findAllByTestId(screen.baseElement, 'matchup-game-line').flatMap(line => textHosts(line).filter(node => node.textContent === 'Q3 11:20'))
    expect(times).toHaveLength(2)
    // The caption size of sideMeta, ending in an ellipsis rather than the compact clip.
    expect(times.every(time => isOneLine(time) && classes(time).includes('sideMeta') && !classes(time).includes('sideMetaCompact') && !classes(time).includes('compactGameText'))).toBe(true)
    const names = findAllByTestId(screen.baseElement, 'matchup-player-name')
    // useFittedText shrinks a desktop name to fit; sideName clips it at the small size.
    expect(names.every(name => classes(name).includes('sideName') && !classes(name).includes('sideNameCompact'))).toBe(true)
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
    await act(async () => { screen = render(React.createElement(MatchupRow, rowProps())) })
    const row = findMock(screen.baseElement, 'MotionView').children[0] as HTMLElement
    // matchupRowCompact drops the row's gap and vertical padding; the compact sides pad 8 outside and 4 beside the slot.
    expect(classes(row)).toEqual(expect.arrayContaining(['matchupRow', 'matchupRowCompact']))
    const sides = (row.children as HTMLElement[]).filter(child => typeof child !== 'string')
    expect(classes(sides[0])).toContain('rowSideLeftCompact')
    expect(classes(sides[2])).toContain('rowSideRightCompact')
    expect([componentTokens.matchupRow.compactPaddingHorizontal, componentTokens.matchupRow.compactScoreGap]).toEqual([8, 4])
    const chip = findByLabel(screen.baseElement, 'PG slot, Mine')
    expect(classes(chip)).toEqual(expect.arrayContaining(['slotChipCenter', 'slotChipCenterCompact']))
    expect(componentTokens.matchupRow.compactSlotWidth).toBe(44)
    const chipText = textHosts(chip).find(node => node.textContent === 'PG')
    expect(typeof chipText!.props.onClick).toBe('function')
    expect(chipText!.getAttribute('role')).toBeNull()
    const scores = findAllMocks(screen.baseElement, 'PressButton').filter(node => String(node.props['aria-label']).startsWith('Score breakdown'))
    // A 44-wide, full-height target above its neighbors whose hit area reaches 12 toward the slot without moving the score.
    expect(scores.every(node => classes(node).includes('scoreTargetCompact'))).toBe(true)
    expect(classes(scores[0])).toContain('scoreTargetCompactLeft')
    expect(classes(scores[1])).toContain('scoreTargetCompactRight')
    const avatars = findAllMocks(screen.baseElement, 'Avatar')
    expect(avatars.every(avatar => avatar.props.size === 32)).toBe(true)
    const frames = findAllByTestId(screen.baseElement, 'matchup-player-avatar')
    expect(frames.every(frame => flatStyle(frame.props.style).width === 34 && flatStyle(frame.props.style).height === 34)).toBe(true)
    const playerContents = avatars.map(avatar => avatar.parentElement!.parentElement!.parentElement!.parentElement!)
    expect(playerContents.every(content => classes(content).includes('playerContent') && classes(content).includes('playerContentCompact'))).toBe(true)
    expect(playerContents.map(content => flatStyle(content.props.style).justifyContent)).toEqual(['flex-start', 'flex-end'])
    const textColumns = findAllByTestId(screen.baseElement, 'matchup-player-text')
    expect(textColumns.map(column => column.children.length)).toEqual([2, 2])
    // The name row beside the avatar is one row-title line tall, with the compact gap.
    const nameRows = findAllByTestId(screen.baseElement, 'matchup-player-name').map(name => name.parentElement!)
    expect(nameRows.every(row => ['nameRow', 'nameRowCompact', 'nameRowBesideAvatar'].every(name => classes(row).includes(name)))).toBe(true)
    expect(nameRows.map(row => flatStyle(row.props.style))).toEqual([{ justifyContent: 'flex-start' }, { justifyContent: 'flex-end' }])
    const detailRows = textColumns.map(text => (text.children as HTMLElement[])[1])
    expect(detailRows.every(row => classes(row).includes('detailRow'))).toBe(true)
    const gameLines = findAllByTestId(screen.baseElement, 'matchup-game-line')
    expect(gameLines.every(line => classes(line).includes('gameLineCompact'))).toBe(true)
    expect([...screen.baseElement.querySelectorAll<HTMLElement>('img')].every(logo => flatStyle(logo.props.style).width === 14)).toBe(true)
})

it.each([
    [true, 34, 32],
    [false, 34, 32],
])('keeps the full portrait at compact=%s', async (compact, frame, size) => {
    await act(async () => { screen = render(React.createElement(MatchupRow, { ...rowProps(), compact })) })
    expect(findAllByTestId(screen.baseElement, 'matchup-player-avatar').every(node => flatStyle(node.props.style).width === frame && flatStyle(node.props.style).height === frame)).toBe(true)
    expect(findAllMocks(screen.baseElement, 'Avatar').every(node => node.props.size === size)).toBe(true)
})

it('uses eight-pixel outer padding on every compact side', async () => {
    await act(async () => { screen = render(React.createElement(MatchupRow, rowProps())) })
    const row = findMock(screen.baseElement, 'MotionView').children[0] as HTMLElement
    const sides = (row.children as HTMLElement[]).filter(child => typeof child !== 'string')
    expect([classes(sides[0]), classes(sides[2])]).toEqual([expect.arrayContaining(['rowSideLeftCompact']), expect.arrayContaining(['rowSideRightCompact'])])
    expect([componentTokens.matchupRow.compactPaddingHorizontal, componentTokens.matchupRow.compactScoreGap]).toEqual([8, 4])
    await act(async () => screen.rerender(React.createElement(MatchupRow, { ...rowProps(), myPlayer: null, oppPlayer: null })))
    const emptySides = ((findMock(screen.baseElement, 'MotionView').children[0] as HTMLElement).children as HTMLElement[]).filter(child => typeof child !== 'string')
    expect([classes(emptySides[0]), classes(emptySides[2])]).toEqual([expect.arrayContaining(['rowSideLeftCompact']), expect.arrayContaining(['rowSideRightCompact'])])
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
    await act(async () => { screen = render(React.createElement(MatchupRow, { ...rowProps(), liveTeams: new Set(['TOR', 'OKC']) })) })
    // sideActiveLeftCompact and sideActiveRightCompact come last, so the accent replaces the desktop insets: 8 - 3 outside, 4 inside, no margin.
    const row = findMock(screen.baseElement, 'MotionView').children[0] as HTMLElement
    const sides = (row.children as HTMLElement[]).filter(child => typeof child !== 'string')
    expect(classes(sides[0]).filter(name => /^(?:rowSide|side|starter)/.test(name)))
        .toEqual(['rowSideLeft', 'rowSideLeftCompact', 'sideActive', 'sideActiveLeft', 'starterActiveLeft', 'sideActiveLeftCompact'])
    expect(classes(sides[2]).filter(name => /^(?:rowSide|side|starter)/.test(name)))
        .toEqual(['rowSideRight', 'rowSideRightCompact', 'sideActive', 'sideActiveRight', 'starterActiveRight', 'sideActiveRightCompact'])
})

it('marks a last-known period during an outage', async () => {
    const game = { opponent: 'OKC', isHome: false, status: 'InProgress', statusText: 'Q1 8:42', statusLabel: null, clockUnavailable: true, lastKnownPeriod: 'Q1' }
    const mirror = { ...game, opponent: 'TOR', isHome: true }
    await act(async () => { screen = render(React.createElement(MatchupRow, { ...rowProps(), teamMatchups: new Map([['TOR', game], ['OKC', mirror]]) })) })
    const lines = findAllByTestId(screen.baseElement, 'matchup-game-line')
    expect(lines.map(labelOf)).toEqual(['TOR @ OKC, last known Q1, live time unavailable', 'OKC vs TOR, last known Q1, live time unavailable'])
    expect(lines.map(line => texts(line))).toEqual([['@', 'Last Q1'], ['vs', 'Last Q1']])
    const suffix = textHosts(lines[0]).at(-1)!
    // Secondary text (gameSuffixUnavailable), then the compact clock's regular display face (compactGameText).
    expect(classes(suffix).slice(-2)).toEqual(['gameSuffixUnavailable', 'compactGameText'])
})

it('names a last-known halftime in full on the accessible label', async () => {
    const game = { opponent: 'OKC', isHome: false, status: 'InProgress', statusText: 'Halftime', statusLabel: null, clockUnavailable: true, lastKnownPeriod: 'Half' }
    const mirror = { ...game, opponent: 'TOR', isHome: true }
    await act(async () => { screen = render(React.createElement(MatchupRow, { ...rowProps(), teamMatchups: new Map([['TOR', game], ['OKC', mirror]]) })) })
    const lines = findAllByTestId(screen.baseElement, 'matchup-game-line')
    expect(lines.map(labelOf)).toEqual(['TOR @ OKC, last known Halftime, live time unavailable', 'OKC vs TOR, last known Halftime, live time unavailable'])
    expect(lines.map(line => texts(line))).toEqual([['@', 'Last Half'], ['vs', 'Last Half']])
})

it('keeps an unavailable outage clock at the phone size without shrinking', async () => {
    const game = { opponent: 'OKC', isHome: false, status: 'InProgress', statusLabel: null, clockUnavailable: true, lastKnownPeriod: null }
    const mirror = { ...game, opponent: 'TOR', isHome: true }
    await act(async () => { screen = render(React.createElement(MatchupRow, { ...rowProps(), teamMatchups: new Map([['TOR', game], ['OKC', mirror]]) })) })
    const lines = findAllByTestId(screen.baseElement, 'matchup-game-line')
    expect(lines.map(labelOf)).toEqual(['TOR @ OKC, game time unavailable', 'OKC vs TOR, game time unavailable'])
    const clocks = findAllByTestId(screen.baseElement, 'matchup-game-clock')
    expect(clocks.map(clock => clock.textContent)).toEqual(['Time N/A', 'Time N/A'])
    expect(clocks.every(clock => clock.props.style === undefined && classes(clock).includes('sideMetaCompact'))).toBe(true)
})

it('keeps the compact joiner and the full clock visible on both sides', async () => {
    const game = { opponent: 'OKC', isHome: false, status: 'InProgress', statusText: '2OT 5:00' }
    const mirror = { ...game, opponent: 'TOR', isHome: true }
    await act(async () => { screen = render(React.createElement(MatchupRow, { ...rowProps(), teamMatchups: new Map([['TOR', game], ['OKC', mirror]]) })) })
    const lines = findAllByTestId(screen.baseElement, 'matchup-game-line')
    expect(lines.map(labelOf)).toEqual(['TOR @ OKC 2OT 5:00', 'OKC vs TOR 2OT 5:00'])
    const joiners = findAllByTestId(screen.baseElement, 'matchup-game-joiner')
    expect(joiners.map(node => node.textContent)).toEqual(['@', 'vs'])
    expect(joiners.every(node => node.props.style === undefined && classes(node).includes('gameFixed'))).toBe(true)
    const clocks = findAllByTestId(screen.baseElement, 'matchup-game-clock')
    expect(clocks.map(node => node.textContent)).toEqual(['2OT 5:00', '2OT 5:00'])
    expect(clocks.every(node => classes(node).includes('sideMetaCompact') && classes(node).includes('compactGameText'))).toBe(true)
    expect(lines.map(line => [flatStyle(line.props.style).justifyContent, ...texts(line)])).toEqual([
        ['flex-start', '@', '2OT 5:00'],
        ['flex-end', 'vs', '2OT 5:00'],
    ])
})

it('keeps the compact home/away marker at its original weight and the clock at the phone size', async () => {
    const game = { opponent: 'OKC', isHome: false, gameTime: '2026-10-28T23:00:42Z', status: 'InProgress', statusText: 'Q1 8:42', statusLabel: 'Q1 8:42' }
    const mirror = { ...game, opponent: 'TOR', isHome: true }
    await act(async () => { screen = render(React.createElement(MatchupRow, { ...rowProps(), teamMatchups: new Map([['TOR', game], ['OKC', mirror]]) })) })
    const joiners = findAllByTestId(screen.baseElement, 'matchup-game-joiner')
    expect(joiners.map(node => node.textContent)).toEqual(['@', 'vs'])
    // The joiner keeps the caption size of sideMeta at gameText's semibold weight in the default face.
    expect(joiners.every(node => classes(node).join(' ') === 'sideMeta meta text oneLine gameText gameFixed')).toBe(true)
    const clocks = findAllByTestId(screen.baseElement, 'matchup-game-clock')
    expect(clocks.map(node => node.textContent)).toEqual(['Q1 8:42', 'Q1 8:42'])
    expect(clocks.every(node => classes(node).includes('sideMetaCompact') && classes(node).at(-1) === 'compactGameText')).toBe(true)
})

it('keeps the compact marker weight and clock size while the game is live', async () => {
    const game = { opponent: 'OKC', isHome: false, gameTime: '2026-10-28T23:00:42Z', status: 'InProgress', statusText: 'Q1 8:42', statusLabel: 'Q1 8:42' }
    const mirror = { ...game, opponent: 'TOR', isHome: true }
    await act(async () => { screen = render(React.createElement(MatchupRow, { ...rowProps(), liveTeams: new Set(['TOR', 'OKC']), teamMatchups: new Map([['TOR', game], ['OKC', mirror]]) })) })
    const joiners = findAllByTestId(screen.baseElement, 'matchup-game-joiner')
    // Live text is primary dark (statLineLive); the joiner keeps gameText's semibold and the clock compactGameText's regular weight.
    expect(joiners.every(node => classes(node).join(' ') === 'sideMeta meta text oneLine gameText statLineLive gameFixed')).toBe(true)
    const clocks = findAllByTestId(screen.baseElement, 'matchup-game-clock')
    expect(clocks.every(node => classes(node).includes('statLineLive') && classes(node).includes('sideMetaCompact') && classes(node).at(-1) === 'compactGameText')).toBe(true)
})

it('shows the own team logo beside the name when the player has no game today', async () => {
    await act(async () => { screen = render(React.createElement(MatchupRow, { ...rowProps(), playingTeams: new Set<string>(), teamMatchups: new Map<string, { opponent: string; isHome: boolean }>() })) })
    expect(findAllByTestId(screen.baseElement, 'matchup-game-line')).toHaveLength(0)
    const textColumns = findAllByTestId(screen.baseElement, 'matchup-player-text')
    expect(textColumns.map(text => text.children.length)).toEqual([1, 1])
    const nameRows = findAllByTestId(screen.baseElement, 'matchup-player-name').map(name => name.parentElement!)
    expect(nameRows.map(row => [...row.querySelectorAll<HTMLElement>('img')].map(logo => logo.getAttribute('alt')))).toEqual([['TOR'], ['OKC']])
    expect(nameRows.every(row => classes(row).includes('nameRowBesideAvatar'))).toBe(true)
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
