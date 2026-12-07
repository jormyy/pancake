import { useFittedText } from '@/components/ui/useFittedText'
import { memo, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { View, Text, StyleSheet, Platform } from 'react-native'
import { LineupPlayer } from '@/lib/lineup'
import { LiveStatLine } from '@/lib/games'
import { computeLiveFantasyPoints } from '@/lib/scoring'
import { slotColor } from '@/constants/positions'
import { alpha, borderWidth, colors, componentTokens, controlSize, fontWeight, radii, spacing, textStyles, typeScale } from '@/constants/tokens'
import { PosTag } from '@/components/PosTag'
import { TeamLogo } from '@/components/TeamLogo'
import { InjuryTag } from '@/components/InjuryTag'
import { InjuryBadge } from '@/components/Badge'
import { formatAvgPoints, formatPoints, playerHeadshotUrl } from '@/lib/format'
import type { StatColumn } from '@/lib/score-breakdown'
import { MotionPressable, MotionView } from '@/components/Motion'
import { Avatar } from '@/components/Avatar'
import { formatLeagueClock } from '@/lib/timezone'
import { LOGO_CHARS, matchupName } from '@/components/player/matchup-name'
import { gameClockLabel, gamePeriodLabel, sameMatchupGame, type MatchupGame } from '@/lib/game-clock'

export { gamePeriodLabel, sameMatchupGame, type MatchupGame }

const SLOT_W = componentTokens.matchupRow.slotWidth
const FPTS_W = componentTokens.matchupRow.pointsWidth
const STAT_COL_W = componentTokens.matchupRow.statWidth
const STAT_COL_WIDE_W = componentTokens.matchupRow.wideStatWidth
const NAME_MIN_W = componentTokens.matchupRow.nameMinWidth
const COMPACT_SCORE_TARGET_W = componentTokens.matchupRow.compactScoreTargetWidth
const COMPACT_SCORE_W = componentTokens.matchupRow.compactScoreWidth
const COMPACT_SCORE_HIT_INSET = componentTokens.matchupRow.compactScoreHitInset
const STABLE_PLACEHOLDER = '—'

export function sameLiveStatLine(a: LiveStatLine | undefined, b: LiveStatLine | undefined): boolean {
    return a === b || Boolean(a && b && a.points === b.points && a.rebounds === b.rebounds && a.assists === b.assists
        && a.steals === b.steals && a.blocks === b.blocks && a.turnovers === b.turnovers && a.threeMade === b.threeMade
        && a.fgMade === b.fgMade && a.fgAttempted === b.fgAttempted && a.ftMade === b.ftMade && a.ftAttempted === b.ftAttempted
        && a.fouls === b.fouls && a.doubleDouble === b.doubleDouble && a.tripleDouble === b.tripleDouble
        && a.minutesPlayed === b.minutesPlayed && a.didNotPlay === b.didNotPlay)
}

function statColumnsWidth(columns: StatColumn[]): number {
    return columns.reduce((total, column) => total + (column.wide ? STAT_COL_WIDE_W : STAT_COL_W), 0)
}

export function statLineupWidth(columns: StatColumn[]): number {
    const side = FPTS_W + spacing.sm + statColumnsWidth(columns) + NAME_MIN_W + spacing.sm
    return 2 * side + SLOT_W + 2 * spacing.md
}

function emptySlotLabel(slotType: string): string {
    if (slotType === 'BE') return 'Empty bench slot'
    if (slotType === 'IR') return 'Empty IR slot'
    if (slotType === 'TX') return 'Empty taxi slot'
    return 'No starter'
}

function stopSlotLabelTap(event: { stopPropagation?: () => void }) {
    event.stopPropagation?.()
}

function matchupParts(team: string | null | undefined, matchup: MatchupGame | undefined, timezone?: string) {
    if (!team || !matchup) return null
    let suffix = matchup.statusLabel
    if (suffix === undefined) {
        const time = matchup.gameTime ? formatLeagueClock(matchup.gameTime, matchup.timezone ?? timezone) : null
        suffix = gameClockLabel({ status: matchup.status, statusText: matchup.statusText })
            ?? (matchup.status === 'InProgress' ? null : time && time !== 'unknown' ? time : null)
    }
    const clockUnavailable = Boolean(matchup.clockUnavailable ?? (matchup.statusLabel === undefined && matchup.status === 'InProgress' && !suffix))
    const lastKnownPeriod = clockUnavailable ? matchup.lastKnownPeriod ?? null : null
    if (clockUnavailable) suffix = lastKnownPeriod ? `Last ${lastKnownPeriod}` : null
    return { team, opponent: matchup.opponent, joiner: matchup.isHome ? 'vs' : '@', suffix, clockUnavailable, lastKnownPeriod }
}

function matchupLine(parts: ReturnType<typeof matchupParts>): string {
    if (!parts) return ''
    if (parts.clockUnavailable) {
        const base = `${parts.team} ${parts.joiner} ${parts.opponent}`
        return parts.lastKnownPeriod
            ? `${base}, last known ${parts.lastKnownPeriod === 'Half' ? 'Halftime' : parts.lastKnownPeriod}, live time unavailable`
            : `${base}, game time unavailable`
    }
    return [parts.team, parts.joiner, parts.opponent, parts.suffix].filter(Boolean).join(' ')
}

const GAME_LOGO_SIZE = 14
const COMPACT_GAME_LOGO_SIZE = componentTokens.matchupRow.compactGameLogo
const COMPACT_GAME_LINE_GAP = componentTokens.matchupRow.compactGameLineGap

const NAME_LINE_HEIGHT = textStyles.rowTitle.lineHeight
const AVATAR_FRAME = NAME_LINE_HEIGHT + spacing.xxs + componentTokens.matchupRow.gameLineHeight

function useCompactJoinerFit(enabled: boolean, clock: string) {
    const lineRef = useRef<View>(null)
    const joinerRef = useRef<Text>(null)
    const hiddenRef = useRef(false)
    const joinerWidthRef = useRef(0)
    const [hidden, setHidden] = useState(false)
    useLayoutEffect(() => {
        if (!enabled || Platform.OS !== 'web' || typeof document === 'undefined') {
            hiddenRef.current = false
            joinerWidthRef.current = 0
            setHidden(false)
            return
        }
        const line = lineRef.current as unknown as HTMLElement | null
        const joiner = joinerRef.current as unknown as HTMLElement | null
        if (!line || !joiner || typeof line.getBoundingClientRect !== 'function') return
        let disposed = false
        const fit = () => {
            if (disposed) return
            const joinerWidth = joiner.getBoundingClientRect().width
            if (joinerWidth > 0) joinerWidthRef.current = joinerWidth
            const others = Array.from(line.children as HTMLCollection).filter(child => child !== joiner)
            const contentWidth = others.reduce((total, child) => total + child.getBoundingClientRect().width, 0)
                + COMPACT_GAME_LINE_GAP * Math.max(0, others.length - 1)
                + (joinerWidthRef.current > 0 ? joinerWidthRef.current + COMPACT_GAME_LINE_GAP : 0)
            const width = Math.max(contentWidth, hiddenRef.current ? 0 : line.scrollWidth)
            const next = width > line.clientWidth
            if (next === hiddenRef.current) return
            hiddenRef.current = next
            setHidden(next)
        }
        fit()
        const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(fit)
        observer?.observe(line)
        void document.fonts?.ready.then(fit)
        return () => { disposed = true; observer?.disconnect() }
    }, [enabled, clock])
    return { lineRef, joinerRef, hidden }
}

function LineupAvatar({ player }: { player: LineupPlayer }) {
    const frame = AVATAR_FRAME
    const size = frame - 2
    return (
        <View style={styles.avatarSlot}>
            <View testID="matchup-player-avatar" style={[styles.lineupAvatarFrame, { width: frame, height: frame, borderRadius: frame / 2 }]}>
                <Avatar
                    name={player.displayName}
                    uri={playerHeadshotUrl(player.nbaId && /^\d+$/.test(player.nbaId) ? player.nbaId : null) ?? undefined}
                    color={colors.bgMuted}
                    textColor={colors.textSecondary}
                    size={size}
                />
            </View>
            <InjuryTag status={player.injuryStatus} avatarSize={frame} />
        </View>
    )
}

function specificPositions(positions: string[] | null | undefined): string[] {
    const list = positions ?? []
    const specific = list.filter((pos) => pos !== 'G' && pos !== 'F' && pos !== 'UTIL')
    return specific.length > 0 ? specific : list
}

function LiveTag() {
    return (
        <View style={styles.liveBadgeRow} accessibilityLabel="Live">
            <Text style={styles.lockedBadge}>LIVE</Text>
        </View>
    )
}

function FantasyScore({
    value,
    projection,
    isLive,
    isFinal,
    side,
    compact = false,
    dense = false,
}: {
    value: number | null

    projection?: number
    isLive: boolean
    isFinal: boolean
    side: 'left' | 'right'
    compact?: boolean
    dense?: boolean
}) {
    const projected = value == null && projection != null
    const displayValue = value != null ? formatPoints(value) : projected ? formatAvgPoints(projection) : '-'
    return (
        <Text
            style={[
                styles.fptsNum,
                compact && styles.fptsNumCompact,
                dense && styles.fptsNumDense,
                side === 'left' && styles.fptsLeft,
                side === 'left' && compact && styles.fptsLeftCompact,
                side === 'right' && compact && styles.fptsRightCompact,
                value == null && styles.fptsPlaceholder,
                projected && styles.fptsProjected,
                value != null && isLive && styles.fptsLive,
                value != null && isFinal && styles.fptsFinal,
            ]}
            numberOfLines={1}
            adjustsFontSizeToFit
            minimumFontScale={0.72}
            ellipsizeMode="clip"
        >
            {displayValue}
        </Text>
    )
}

function StatCells({ columns, stats, isLive }: { columns: StatColumn[]; stats?: LiveStatLine; isLive: boolean }) {
    const played = stats != null && !stats.didNotPlay
    return (
        <View style={styles.statCells}>
            {columns.map((column) => (
                <Text
                    key={column.key}
                    style={[
                        styles.statCell,
                        { width: column.wide ? STAT_COL_WIDE_W : STAT_COL_W },
                        !played && styles.statCellEmpty,
                        played && isLive && styles.statCellLive,
                    ]}
                    numberOfLines={1}
                >
                    {played ? column.value(stats) : '–'}
                </Text>
            ))}
        </View>
    )
}

export function MatchupColumnHeader({ columns }: { columns: StatColumn[] }) {
    const labels = (
        <View style={styles.statCells}>
            {columns.map((column) => (
                <Text key={column.key} style={[styles.columnLabel, { width: column.wide ? STAT_COL_WIDE_W : STAT_COL_W }]}>
                    {column.label}
                </Text>
            ))}
        </View>
    )
    return (
        <View style={[styles.matchupRow, styles.columnHeader]} aria-hidden>
            <View style={styles.rowSideLeft}>
                <View style={styles.playerBlockSpacer} />
                {labels}
                <Text style={[styles.columnLabel, styles.columnLabelFpts, styles.columnLabelLeft]}>FP</Text>
            </View>
            <View style={{ width: SLOT_W }} />
            <View style={styles.rowSideRight}>
                <Text style={[styles.columnLabel, styles.columnLabelFpts]}>FP</Text>
                {labels}
                <View style={styles.playerBlockSpacer} />
            </View>
        </View>
    )
}

function PlayerSide({
    side,
    player,
    slotType,
    placeholderOnly,
    hasGame,
    isLive,
    stats,
    fpts,
    isFinal,
    matchup,
    timezone,
    compact,
    dense,
    statColumns,
    onOpenPlayer,
    onOpenDetails,
    projection,
}: {
    side: 'left' | 'right'
    player: LineupPlayer | null
    slotType: string
    placeholderOnly: boolean
    hasGame: boolean
    isLive: boolean
    stats?: LiveStatLine
    fpts: number | null
    isFinal: boolean
    matchup?: MatchupGame
    timezone?: string
    compact: boolean
    dense: boolean
    statColumns: StatColumn[] | null
    onOpenPlayer?: () => void
    onOpenDetails?: () => void

    projection?: number
}) {

    const displayName = player ? matchupName(player.displayName, player.nbaTeam ? LOGO_CHARS : 0) : ''
    const nameRef = useFittedText(displayName, !compact)
    const gameParts = player ? matchupParts(player.nbaTeam, matchup, timezone) : null
    const detail = matchupLine(gameParts)
    const clockText = gameParts?.suffix ?? (gameParts?.clockUnavailable ? 'Time N/A' : '')
    const joinerFit = useCompactJoinerFit(compact && Boolean(gameParts) && Boolean(clockText), clockText)
    const left = side === 'left'
    const align = left ? 'flex-start' : 'flex-end'
    const mirror = (items: ReactNode[]) => (left ? items : [...items].reverse())

    let block: ReactNode
    if (!player) {

        block = (
            <>
                <View style={[styles.nameRow, compact && styles.nameRowCompact, { justifyContent: align }]}>
                    <Text style={placeholderOnly ? styles.sideMeta : styles.emptySlotText} numberOfLines={1} ellipsizeMode="clip">
                        {placeholderOnly ? STABLE_PLACEHOLDER : compact ? 'Empty' : emptySlotLabel(slotType)}
                    </Text>
                </View>
            </>
        )
    } else {
        const playedToday = stats != null && !stats.didNotPlay
        const injury = player.injuryStatus ?? null

        const sittingOut = !playedToday && injury?.toLowerCase() === 'out'
        const gameTextStyle = [styles.sideMeta, compact && styles.sideMetaCompact, matchup && styles.gameText, playedToday && !compact && styles.detailTextStats, isLive && styles.statLineLive]
        const badge = <InjuryBadge key="injury" status={injury} />
        const name = (
            <Text
                key="name"
                ref={nameRef}
                adjustsFontSizeToFit={!compact}
                testID="matchup-player-name"
                style={[styles.sideName, compact && styles.sideNameCompact, dense && styles.sideNameDense, !hasGame && styles.noGameName]}
                numberOfLines={1}
                ellipsizeMode={compact ? 'tail' : 'clip'}
            >
                {displayName}
            </Text>
        )
        const logo = player.nbaTeam ? <TeamLogo key={`logo-${player.nbaTeam}`} team={player.nbaTeam} size={compact ? COMPACT_GAME_LOGO_SIZE : GAME_LOGO_SIZE} textStyle={[styles.sideMeta, compact && styles.gameFixed]} /> : null
        const text = (
            <View key="text" testID="matchup-player-text" style={[styles.playerText, { alignItems: align }]}>
                <View style={[styles.nameRow, compact && styles.nameRowCompact, styles.nameRowBesideAvatar, { justifyContent: align }]}>

                    {left ? [badge, name, logo] : [name, logo, badge]}
                </View>

                {detail || hasGame || !compact ? (
                    <View style={[styles.detailRow, { justifyContent: align }]}>
                        {mirror([
                            isLive && !sittingOut && !compact ? <LiveTag key="live" /> : null,
                            ...(!compact ? specificPositions(player.eligiblePositions).map((pos) => <PosTag key={pos} position={pos} />) : []),

                            gameParts ? (
                                <View ref={joinerFit.lineRef} key="detail" testID="matchup-game-line" accessible accessibilityLabel={detail} style={[styles.gameLine, compact && styles.gameLineCompact, { justifyContent: align }]}>
                                    <Text ref={joinerFit.joinerRef} testID="matchup-game-joiner" style={[gameTextStyle, styles.gameFixed, compact && joinerFit.hidden && styles.joinerHidden]} numberOfLines={1}>{gameParts.joiner}</Text>
                                    <TeamLogo key={`opponent-${gameParts.opponent}`} team={gameParts.opponent} size={compact ? COMPACT_GAME_LOGO_SIZE : GAME_LOGO_SIZE} textStyle={[gameTextStyle, compact && styles.gameFixed]} />
                                    {clockText ? (
                                        <Text
                                            testID="matchup-game-clock"
                                            style={[gameTextStyle, styles.gameSuffix, compact && styles.gameSuffixCompact, gameParts.clockUnavailable && styles.gameSuffixUnavailable]}
                                            numberOfLines={1}
                                            ellipsizeMode={compact ? 'clip' : 'tail'}
                                        >
                                            {clockText}
                                        </Text>
                                    ) : null}
                                </View>
                            ) : (
                                <Text key="detail" testID="matchup-game-line" style={[styles.sideMeta, styles.detailText]} numberOfLines={1} ellipsizeMode="clip">{'\u00a0'}</Text>
                            ),
                        ])}
                    </View>
                ) : null}
            </View>
        )
        block = <View style={[styles.playerContent, compact && styles.playerContentCompact, { justifyContent: align }]}>
            {mirror([<LineupAvatar key="avatar" player={player} />, text])}
        </View>
    }

    const gameStarted = stats != null || isLive || matchup?.status === 'InProgress' || matchup?.status === 'Final'
    const score = (
        <MotionPressable key="score" style={[styles.scoreTarget, compact && styles.scoreTargetCompact, compact && (left ? styles.scoreTargetCompactLeft : styles.scoreTargetCompactRight)]} onPress={onOpenDetails} disabled={!player || !onOpenDetails}
            accessibilityRole="button" accessibilityLabel={player ? `Score breakdown for ${player.displayName}` : 'Empty score'}>
            <FantasyScore value={player && gameStarted ? fpts ?? 0 : null}
                isLive={isLive} isFinal={isFinal} side={side} compact={compact} dense={dense} />
        </MotionPressable>
    )
    const body = (
        <MotionPressable key="body" style={[styles.playerBlock, compact && styles.playerBlockCompact, dense && !compact && styles.playerBlockDense, { alignItems: align }]}
            onPress={onOpenPlayer} disabled={!player || !onOpenPlayer} accessibilityRole="button"
            accessibilityLabel={player ? `Open ${player.displayName} player profile` : emptySlotLabel(slotType)}>
            {block}
        </MotionPressable>
    )
    const cells = statColumns ? <StatCells key="cells" columns={statColumns} stats={player ? stats : undefined} isLive={isLive} /> : null
    return <>{left ? [body, cells, score] : [score, cells, body]}</>
}

type MatchupRowProps = {
    myPlayer: LineupPlayer | null
    oppPlayer: LineupPlayer | null
    slotType: string
    slotIndex: number
    playingTeams: Set<string>
    liveStats: Map<string, LiveStatLine>
    liveTeams: Set<string>
    onCourt?: Set<string>
    scoringSettings: Record<string, number>
    teamMatchups: Map<string, MatchupGame>
    timezone?: string
    isExtraOppRow?: boolean
    compact?: boolean
    dense?: boolean
    motionDelay?: number
    statColumns?: StatColumn[] | null
    onOpenPlayer?: (player: LineupPlayer) => void
    onOpenDetails?: (row: { myPlayer: LineupPlayer | null; oppPlayer: LineupPlayer | null; slotType: string }) => void
    projections?: Map<string, number>
}

function MatchupRowImpl({
    myPlayer,
    oppPlayer,
    slotType,
    slotIndex,
    playingTeams,
    liveStats,
    liveTeams,
    scoringSettings,
    teamMatchups,
    timezone,
    isExtraOppRow = false,
    compact = false,
    dense = false,
    motionDelay = 0,
    statColumns = null,
    onOpenDetails,
    onOpenPlayer,
    projections,
}: MatchupRowProps) {
    const chipColor = slotColor(slotType)

    const strongSlot = slotType !== 'BE' && slotType !== 'TX'
    const myStats = myPlayer ? liveStats.get(myPlayer.playerId) : undefined
    const oppStats = oppPlayer ? liveStats.get(oppPlayer.playerId) : undefined

    const reserveSlot = slotType === 'IR' || slotType === 'TX'
    const starterSlot = !reserveSlot && slotType !== 'BE'
    const myIsLive = !reserveSlot && myPlayer?.nbaTeam ? liveTeams.has(myPlayer.nbaTeam) : false
    const oppIsLive = !reserveSlot && oppPlayer?.nbaTeam ? liveTeams.has(oppPlayer.nbaTeam) : false
    const myIsFinal = !reserveSlot && myPlayer?.nbaTeam ? teamMatchups.get(myPlayer.nbaTeam)?.status === 'Final' : false
    const oppIsFinal = !reserveSlot && oppPlayer?.nbaTeam ? teamMatchups.get(oppPlayer.nbaTeam)?.status === 'Final' : false
    const myFpts = myStats && !myStats.didNotPlay ? computeLiveFantasyPoints(myStats, scoringSettings) : null
    const oppFpts = oppStats && !oppStats.didNotPlay ? computeLiveFantasyPoints(oppStats, scoringSettings) : null
    const myActive = myIsLive && !myStats?.didNotPlay
    const oppActive = oppIsLive && !oppStats?.didNotPlay
    const openDetails = onOpenDetails && (myPlayer || oppPlayer)
        ? () => onOpenDetails({ myPlayer, oppPlayer, slotType })
        : undefined

    return (
        <MotionView preset="fade" delay={motionDelay}>
            <View
                style={[
                    styles.matchupRow,
                    compact && styles.matchupRowCompact,
                    dense && styles.matchupRowDense,
                ]}
            >
            <View style={[styles.rowSideLeft, compact && styles.rowSideLeftCompact, myActive && styles.sideActive, myActive && styles.sideActiveLeft, myActive && starterSlot && styles.starterActiveLeft, compact && myActive && styles.sideActiveLeftCompact]}>
                <PlayerSide
                    side="left"
                    player={myPlayer}
                    slotType={slotType}
                    placeholderOnly={isExtraOppRow}
                    hasGame={myPlayer?.nbaTeam ? playingTeams.has(myPlayer.nbaTeam) : false}
                    isLive={myIsLive}
                    stats={myStats}
                    fpts={myFpts}
                    isFinal={myIsFinal}
                    matchup={myPlayer?.nbaTeam ? teamMatchups.get(myPlayer.nbaTeam) : undefined}
                    timezone={timezone}
                    compact={compact}
                    dense={dense}
                    statColumns={statColumns}
                    onOpenDetails={openDetails}
                    onOpenPlayer={myPlayer && onOpenPlayer ? () => onOpenPlayer(myPlayer) : undefined}
                    projection={!reserveSlot && myPlayer ? projections?.get(myPlayer.playerId) : undefined}
                />
            </View>

            <View
                style={[
                    styles.slotChipCenter,
                    compact && styles.slotChipCenterCompact,
                    { backgroundColor: alpha(chipColor, 0.13) },
                ]}
                pointerEvents="box-none"
                accessibilityLabel={isExtraOppRow ? undefined : myPlayer
                    ? `${slotType} slot, ${myPlayer.displayName}`
                    : `Empty ${slotType} slot ${slotIndex + 1}`}
            >
                <Text
                    style={[styles.slotChipText, strongSlot && styles.slotChipTextStrong, { color: chipColor }]}
                    {...(Platform.OS === 'web' ? ({ onClick: stopSlotLabelTap } as object) : {})}
                >
                    {isExtraOppRow ? '—' : slotType}
                </Text>
            </View>

            <View style={[styles.rowSideRight, compact && styles.rowSideRightCompact, oppActive && styles.sideActive, oppActive && styles.sideActiveRight, oppActive && starterSlot && styles.starterActiveRight, compact && oppActive && styles.sideActiveRightCompact]}>
                <PlayerSide
                    side="right"
                    player={oppPlayer}
                    slotType={slotType}
                    placeholderOnly={false}
                    hasGame={oppPlayer?.nbaTeam ? playingTeams.has(oppPlayer.nbaTeam) : false}
                    isLive={oppIsLive}
                    stats={oppStats}
                    fpts={oppFpts}
                    isFinal={oppIsFinal}
                    matchup={oppPlayer?.nbaTeam ? teamMatchups.get(oppPlayer.nbaTeam) : undefined}
                    timezone={timezone}
                    compact={compact}
                    dense={dense}
                    statColumns={statColumns}
                    onOpenDetails={openDetails}
                    onOpenPlayer={oppPlayer && onOpenPlayer ? () => onOpenPlayer(oppPlayer) : undefined}
                    projection={!reserveSlot && oppPlayer ? projections?.get(oppPlayer.playerId) : undefined}
                />
            </View>
            </View>
        </MotionView>
    )
}

export function sameMatchupRow(previous: MatchupRowProps, next: MatchupRowProps): boolean {
    if (previous.myPlayer !== next.myPlayer || previous.oppPlayer !== next.oppPlayer) return false
    if (previous.slotType !== next.slotType || previous.slotIndex !== next.slotIndex
        || previous.isExtraOppRow !== next.isExtraOppRow || previous.compact !== next.compact
        || previous.dense !== next.dense || previous.motionDelay !== next.motionDelay
        || previous.timezone !== next.timezone) return false
    if (previous.onOpenPlayer !== next.onOpenPlayer || previous.onOpenDetails !== next.onOpenDetails) return false
    if (previous.scoringSettings !== next.scoringSettings || previous.statColumns !== next.statColumns) return false
    const myTeam = previous.myPlayer?.nbaTeam ?? null, oppTeam = previous.oppPlayer?.nbaTeam ?? null
    for (const team of [myTeam, oppTeam]) {
        if (!team) continue
        if (!sameMatchupGame(previous.teamMatchups.get(team), next.teamMatchups.get(team))) return false
        if (previous.playingTeams.has(team) !== next.playingTeams.has(team)) return false
        if (previous.liveTeams.has(team) !== next.liveTeams.has(team)) return false
    }
    const myId = previous.myPlayer?.playerId, oppId = previous.oppPlayer?.playerId
    if (!sameLiveStatLine(myId ? previous.liveStats.get(myId) : undefined, myId ? next.liveStats.get(myId) : undefined)) return false
    if (!sameLiveStatLine(oppId ? previous.liveStats.get(oppId) : undefined, oppId ? next.liveStats.get(oppId) : undefined)) return false
    if (myId && previous.projections?.get(myId) !== next.projections?.get(myId)) return false
    if (oppId && previous.projections?.get(oppId) !== next.projections?.get(oppId)) return false
    return true
}

export const MatchupRow = memo(MatchupRowImpl, sameMatchupRow)

const styles = StyleSheet.create({
    matchupRow: {
        borderBottomWidth: borderWidth.thin,
        borderBottomColor: colors.separator,
        flexDirection: 'row',
        alignItems: 'center',
        paddingVertical: componentTokens.matchupRow.paddingVertical,
        gap: componentTokens.matchupRow.gap,
    },
    matchupRowCompact: {
        paddingVertical: spacing.none,
        gap: componentTokens.matchupRow.compactGap,
    },
    matchupRowDense: {
        paddingVertical: spacing.xxs,
    },
    avatarSlot: { flexShrink: 0 },
    lineupAvatarFrame: {
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: colors.bgCard,
        borderWidth: 1,
        borderColor: colors.borderLight,
        flexShrink: 0,
    },
    rowSideLeft: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', paddingLeft: spacing.sm },
    rowSideRight: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', paddingRight: spacing.sm },
    sideActive: { alignSelf: 'stretch', backgroundColor: colors.primaryLight },
    sideActiveLeft: { borderLeftWidth: borderWidth.accent, borderLeftColor: colors.primary, paddingLeft: spacing.md - borderWidth.accent, paddingRight: spacing.sm, marginRight: -spacing.sm },
    starterActiveLeft: { paddingRight: spacing.md, marginRight: -spacing.md },
    sideActiveRight: { borderRightWidth: borderWidth.accent, borderRightColor: colors.primary, paddingRight: spacing.md - borderWidth.accent, paddingLeft: spacing.sm, marginLeft: -spacing.sm },
    starterActiveRight: { paddingLeft: spacing.md, marginLeft: -spacing.md },
    rowSideLeftCompact: { paddingLeft: componentTokens.matchupRow.compactPaddingHorizontal, paddingRight: componentTokens.matchupRow.compactScoreGap },
    rowSideRightCompact: { paddingLeft: componentTokens.matchupRow.compactScoreGap, paddingRight: componentTokens.matchupRow.compactPaddingHorizontal },
    sideActiveLeftCompact: {
        borderLeftWidth: borderWidth.accent,
        borderLeftColor: colors.primary,
        paddingLeft: componentTokens.matchupRow.compactPaddingHorizontal - borderWidth.accent,
        paddingRight: componentTokens.matchupRow.compactScoreGap,
        marginRight: spacing.none,
    },
    sideActiveRightCompact: {
        borderRightWidth: borderWidth.accent,
        borderRightColor: colors.primary,
        paddingRight: componentTokens.matchupRow.compactPaddingHorizontal - borderWidth.accent,
        paddingLeft: componentTokens.matchupRow.compactScoreGap,
        marginLeft: spacing.none,
    },

    scoreTarget: { minHeight: controlSize.minTouch, justifyContent: 'center' },
    scoreTargetCompact: { alignSelf: 'stretch', justifyContent: 'center', width: COMPACT_SCORE_TARGET_W, minHeight: controlSize.minTouch },
    scoreTargetCompactLeft: { alignItems: 'flex-end', marginRight: -COMPACT_SCORE_HIT_INSET, paddingRight: COMPACT_SCORE_HIT_INSET },
    scoreTargetCompactRight: { alignItems: 'flex-start', marginLeft: -COMPACT_SCORE_HIT_INSET, paddingLeft: COMPACT_SCORE_HIT_INSET },
    playerBlock: { flex: 1, minWidth: 0, height: componentTokens.matchupRow.rowHeight, minHeight: componentTokens.matchupRow.rowHeight, justifyContent: 'center', gap: spacing.xxs },
    playerBlockCompact: { minHeight: controlSize.minTouch + spacing.lg },
    playerBlockDense: { minHeight: controlSize.minTouch },
    fptsNum: {
        ...typeScale.number,
        fontWeight: fontWeight.medium,
        color: colors.textMuted,
        width: FPTS_W,
        flexShrink: 0,
        textAlign: 'left',
        marginRight: spacing.sm,
        fontVariant: ['tabular-nums'] as const,
    },
    fptsNumCompact: { ...typeScale.caption, width: COMPACT_SCORE_W },
    fptsNumDense: { ...typeScale.body, width: 40 },
    fptsLeft: { textAlign: 'right', marginRight: spacing.none, marginLeft: spacing.sm },
    fptsLeftCompact: { marginLeft: spacing.none },
    fptsRightCompact: { marginRight: spacing.none },
    fptsPlaceholder: { color: colors.textPlaceholder },
    fptsProjected: { fontWeight: fontWeight.medium },

    fptsFinal: { color: colors.textPrimary, fontWeight: fontWeight.extrabold },
    fptsLive: { color: colors.primaryDark },
    sideName: { ...typeScale.small, fontWeight: fontWeight.bold, color: colors.textPrimary, flexShrink: 1 },
    emptySlotText: { ...typeScale.small, fontWeight: fontWeight.medium, color: colors.textPlaceholder },
    sideNameCompact: { ...textStyles.rowTitle, ...typeScale.micro, fontWeight: fontWeight.bold, flexShrink: 1, minWidth: 0 },
    sideNameDense: { ...typeScale.caption },
    noGameName: { color: colors.textMuted },
    playerContent: { flex: 1, width: '100%', flexDirection: 'row', alignItems: 'center', gap: spacing.xs, minWidth: 0 },
    playerContentCompact: { gap: componentTokens.matchupRow.compactAvatarGap },
    playerText: { flex: 1, minWidth: 0, justifyContent: 'center', gap: spacing.xxs },

    nameRowBesideAvatar: { height: NAME_LINE_HEIGHT },
    nameRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs, height: componentTokens.matchupRow.nameLineHeight, maxWidth: '100%' },
    nameRowCompact: { maxWidth: '100%', minWidth: 0, height: componentTokens.matchupRow.compactNameLineHeight, gap: spacing.xxs, flexShrink: 1 },
    gameText: { color: colors.textPrimary, fontWeight: fontWeight.semibold },
    gameLine: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: spacing.xxs },
    gameLineCompact: { gap: componentTokens.matchupRow.compactGameLineGap },

    gameFixed: { flexShrink: 0 },
    joinerHidden: { ...(Platform.OS === 'web' ? { display: 'none' as const } : {}) },
    gameSuffix: { flexShrink: 1, minWidth: 0, fontVariant: ['tabular-nums'] as const },
    gameSuffixCompact: { flexShrink: 0 },
    gameSuffixUnavailable: { color: colors.textSecondary, fontWeight: fontWeight.semibold },
    detailRow: { width: '100%', flexDirection: 'row', alignItems: 'center', gap: spacing.xxs, height: componentTokens.matchupRow.gameLineHeight, maxWidth: '100%' },
    sideMeta: { ...textStyles.meta, ...typeScale.caption },
    sideMetaCompact: { ...typeScale.micro },
    detailText: { flex: 1, minWidth: 0, ...(Platform.OS === 'web' ? { textOverflow: 'clip' as const } : {}) },
    detailTextStats: { color: colors.textMuted },
    lockedBadge: { ...typeScale.micro, fontWeight: fontWeight.bold, color: colors.successLive },
    liveBadgeRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.xxs },
    statLineLive: { color: colors.primaryDark, fontWeight: fontWeight.semibold },
    slotChipCenter: {
        width: SLOT_W,
        height: controlSize.minTouch,
        borderRadius: radii.md,
        borderCurve: 'continuous' as const,
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
    },
    slotChipCenterCompact: {
        width: componentTokens.matchupRow.compactSlotWidth,
        height: controlSize.minTouch,
        borderRadius: radii.md,
    },
    slotChipText: { ...typeScale.caption, fontWeight: fontWeight.extrabold },
    slotChipTextStrong: { fontWeight: fontWeight.black },
    statCells: { flexDirection: 'row', alignItems: 'center', flexShrink: 0 },
    statCell: {
        ...typeScale.small,
        fontWeight: fontWeight.semibold,
        color: colors.textSecondary,
        textAlign: 'center',
        fontVariant: ['tabular-nums'] as const,
    },
    statCellEmpty: { color: colors.textDisabled, fontWeight: fontWeight.regular },
    statCellLive: { color: colors.primaryDark },
    columnHeader: { paddingVertical: spacing.xs, borderBottomWidth: 1, borderBottomColor: colors.separator },
    columnLabel: { ...textStyles.sectionLabel, ...typeScale.micro, textAlign: 'center' },
    columnLabelFpts: { width: FPTS_W, marginRight: spacing.sm, textAlign: 'left' },
    columnLabelLeft: { marginRight: spacing.none, marginLeft: spacing.sm, textAlign: 'right' },
    playerBlockSpacer: { flex: 1, minWidth: NAME_MIN_W },
})
