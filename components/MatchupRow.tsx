import { useFittedText } from '@/components/ui/useFittedText'
import { memo, useState, type ReactNode } from 'react'
import { LineupPlayer } from '@/lib/lineup'
import { LiveStatLine } from '@/lib/games'
import { computeLiveFantasyPoints } from '@/lib/scoring'
import { slotColor } from '@/constants/positions'
import { alpha, colors, componentTokens, spacing } from '@/constants/tokens'
import { cx } from '@/lib/cx'
import styles from './MatchupRow.module.css'
import { PosTag } from '@/components/PosTag'
import { TeamLogo } from '@/components/TeamLogo'
import { InjuryTag, injuryTagKind } from '@/components/InjuryTag'
import { InjuryBadge } from '@/components/Badge'
import { formatAvgPoints, formatPoints, playerHeadshotUrl } from '@/lib/format'
import type { StatColumn } from '@/lib/score-breakdown'
import { PressButton, MotionView } from '@/components/Motion'
import { Avatar } from '@/components/Avatar'
import { formatLeagueClock } from '@/lib/timezone'
import { fitCompactPlayerName, LOGO_CHARS, matchupName, measureCompactNameWidth } from '@/components/player/matchup-name'
import { gameClockLabel, gamePeriodLabel, sameMatchupGame, type MatchupGame } from '@/lib/game-clock'
import { compactPlayerTextWidth, MATCHUP_AVATAR_FRAME } from '@/lib/matchup-row-layout'

export { gamePeriodLabel, sameMatchupGame, type MatchupGame }

const SLOT_W = componentTokens.matchupRow.slotWidth
const FPTS_W = componentTokens.matchupRow.pointsWidth
const STAT_COL_W = componentTokens.matchupRow.statWidth
const STAT_COL_WIDE_W = componentTokens.matchupRow.wideStatWidth
const NAME_MIN_W = componentTokens.matchupRow.nameMinWidth
const STABLE_PLACEHOLDER = '—'

export function sameLiveStatLine(a: LiveStatLine | undefined, b: LiveStatLine | undefined): boolean {
    return a === b || Boolean(a && b && a.points === b.points && a.rebounds === b.rebounds && a.assists === b.assists
        && a.steals === b.steals && a.blocks === b.blocks && a.turnovers === b.turnovers && a.threeMade === b.threeMade
        && a.fgMade === b.fgMade && a.fgAttempted === b.fgAttempted && a.ftMade === b.ftMade && a.ftAttempted === b.ftAttempted
        && a.fouls === b.fouls && a.doubleDouble === b.doubleDouble && a.tripleDouble === b.tripleDouble
        && a.minutesPlayed === b.minutesPlayed && a.didNotPlay === b.didNotPlay && a.source === b.source && a.onCourt === b.onCourt)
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

// WebKit can redirect a touch on unhandled label padding to a nearby score button.
function stopSlotLabelTap(event: { stopPropagation: () => void }) {
    event.stopPropagation()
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

const AVATAR_FRAME = MATCHUP_AVATAR_FRAME
const INJURY_BADGE_WIDTH = 22
const FALLBACK_COMPACT_VIEWPORT = 375

function LineupAvatar({ player, onCourt }: { player: LineupPlayer; onCourt: boolean }) {
    const frame = AVATAR_FRAME
    const size = frame - 2
    return (
        <div className={styles.avatarSlot}>
            <div data-testid="matchup-player-avatar" className={styles.lineupAvatarFrame} style={{ width: frame, height: frame, borderRadius: frame / 2 }}>
                <Avatar
                    name={player.displayName}
                    uri={playerHeadshotUrl(player.nbaId && /^\d+$/.test(player.nbaId) ? player.nbaId : null) ?? undefined}
                    color={colors.bgMuted}
                    textColor={colors.textSecondary}
                    size={size}
                />
            </div>
            {onCourt ? <span className={styles.onCourt} role="img" aria-label="On court" title="On court" /> : null}
            <InjuryTag status={player.injuryStatus} avatarSize={frame} />
        </div>
    )
}

function specificPositions(positions: string[] | null | undefined): string[] {
    const list = positions ?? []
    const specific = list.filter((pos) => pos !== 'G' && pos !== 'F' && pos !== 'UTIL')
    return specific.length > 0 ? specific : list
}

function LiveTag() {
    return (
        <div className={styles.liveBadgeRow} aria-label="Live">
            <span className={styles.lockedBadge}>LIVE</span>
        </div>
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
        <span
            className={cx(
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
            )}
        >
            {displayValue}
        </span>
    )
}

function StatCells({ columns, stats, isLive }: { columns: StatColumn[]; stats?: LiveStatLine; isLive: boolean }) {
    const played = stats != null && !stats.didNotPlay
    return (
        <div className={styles.statCells}>
            {columns.map((column) => (
                <span key={column.key} className={cx(styles.statCell, column.wide && styles.statWide, !played && styles.statCellEmpty, played && isLive && styles.statCellLive)}>
                    {played ? column.value(stats) : '–'}
                </span>
            ))}
        </div>
    )
}

export function MatchupColumnHeader({ columns }: { columns: StatColumn[] }) {
    const labels = (
        <div className={styles.statCells}>
            {columns.map((column) => (
                <span key={column.key} className={cx(styles.columnLabel, column.wide && styles.statWide)}>
                    {column.label}
                </span>
            ))}
        </div>
    )
    return (
        <div className={cx(styles.matchupRow, styles.columnHeader)} aria-hidden>
            <div className={styles.rowSideLeft}>
                <div className={styles.playerBlockSpacer} />
                {labels}
                <span className={cx(styles.columnLabel, styles.columnLabelFpts, styles.columnLabelLeft)}>FP</span>
            </div>
            <div className={styles.slotSpacer} />
            <div className={styles.rowSideRight}>
                <span className={cx(styles.columnLabel, styles.columnLabelFpts)}>FP</span>
                {labels}
                <div className={styles.playerBlockSpacer} />
            </div>
        </div>
    )
}

function PlayerSide({
    side,
    player,
    slotType,
    placeholderOnly,
    hasGame,
    isLive,
    onCourt,
    stats,
    fpts,
    isFinal,
    matchup,
    timezone,
    compact,
    compactTextWidth,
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
    onCourt: boolean
    stats?: LiveStatLine
    fpts: number | null
    isFinal: boolean
    matchup?: MatchupGame
    timezone?: string
    compact: boolean
    compactTextWidth?: number
    dense: boolean
    statColumns: StatColumn[] | null
    onOpenPlayer?: () => void
    onOpenDetails?: () => void

    projection?: number
}) {

    const [logoText, setLogoText] = useState<HTMLSpanElement | null>(null)
    let displayName = ''
    if (player) {
        if (!compact) {
            displayName = matchupName(player.displayName, player.nbaTeam ? LOGO_CHARS : 0)
        } else {
            const team = player.nbaTeam
            const logoWidth = team && logoText ? Math.ceil(measureCompactNameWidth(team)) : COMPACT_GAME_LOGO_SIZE
            const logoInset = team ? logoWidth + spacing.xxs : 0
            const injuryInset = player.injuryStatus && !injuryTagKind(player.injuryStatus) ? INJURY_BADGE_WIDTH : 0
            const availableWidth = Math.max(0, (compactTextWidth ?? compactPlayerTextWidth(FALLBACK_COMPACT_VIEWPORT)) - logoInset - injuryInset)
            displayName = fitCompactPlayerName(player.displayName, availableWidth)
        }
    }
    const nameRef = useFittedText(displayName, !compact)
    const gameParts = player ? matchupParts(player.nbaTeam, matchup, timezone) : null
    const detail = matchupLine(gameParts)
    const clockText = gameParts?.suffix ?? (gameParts?.clockUnavailable ? 'Time N/A' : '')
    const left = side === 'left'
    const align = left ? 'flex-start' : 'flex-end'
    const mirror = (items: ReactNode[]) => (left ? items : [...items].reverse())

    let block: ReactNode
    if (!player) {

        block = (
            <>
                <div className={cx(styles.nameRow, compact && styles.nameRowCompact)} style={{ justifyContent: align }}>
                    <span className={placeholderOnly ? styles.sideMetaClip : styles.emptySlotText}>
                        {placeholderOnly ? STABLE_PLACEHOLDER : compact ? 'Empty' : emptySlotLabel(slotType)}
                    </span>
                </div>
            </>
        )
    } else {
        const playedToday = stats != null && !stats.didNotPlay
        const injury = player.injuryStatus ?? null

        const sittingOut = !playedToday && injury?.toLowerCase() === 'out'
        const gameJoinerClass = cx(styles.sideMeta, matchup && styles.gameText, playedToday && !compact && styles.detailTextStats, isLive && styles.statLineLive, styles.gameFixed)
        const badge = <InjuryBadge key="injury" status={injury} abbreviated={compact} />
        const name = (
            <span
                key="name"
                ref={nameRef}
                data-testid="matchup-player-name"
                className={cx(styles.sideName, compact && styles.sideNameCompact, dense && styles.sideNameDense, !hasGame && styles.noGameName)}
            >
                {displayName}
            </span>
        )
        const logoSize = compact ? COMPACT_GAME_LOGO_SIZE : GAME_LOGO_SIZE
        const logo = player.nbaTeam ? <TeamLogo key={`logo-${player.nbaTeam}`} team={player.nbaTeam} size={logoSize}
            fallbackRef={compact ? setLogoText : undefined} textClassName={cx(styles.sideMeta, compact && styles.sideMetaCompact)} /> : null
        const showDetail = Boolean(detail) || hasGame || !compact
        const text = (
            <div key="text" data-testid="matchup-player-text" className={styles.playerText} style={{ alignItems: align }}>
                <div className={cx(styles.nameRow, compact && styles.nameRowCompact, styles.nameRowBesideAvatar)} style={{ justifyContent: align }}>
                    {left ? [badge, name, logo] : [name, logo, badge]}
                </div>
                {showDetail ? (
                    <div className={styles.detailRow} style={{ justifyContent: align }}>
                        {mirror([
                            isLive && !sittingOut && !compact ? <LiveTag key="live" /> : null,
                            ...(!compact ? specificPositions(player.eligiblePositions).map((pos) => <PosTag key={pos} position={pos} />) : []),
                            gameParts ? (
                                <div key="detail" data-testid="matchup-game-line" aria-label={detail} className={cx(styles.gameLine, compact && styles.gameLineCompact)} style={{ justifyContent: align }}>
                                    <span data-testid="matchup-game-joiner" className={gameJoinerClass}>{gameParts.joiner}</span>
                                    <TeamLogo key={`opponent-${gameParts.opponent}`} team={gameParts.opponent} size={logoSize} textClassName={gameJoinerClass} />
                                    {clockText ? (
                                        <span
                                            data-testid="matchup-game-clock"
                                            className={cx(styles.sideMeta, compact && styles.sideMetaCompact, matchup && styles.gameText, playedToday && !compact && styles.detailTextStats, isLive && styles.statLineLive, styles.gameSuffix, compact && styles.gameSuffixCompact, gameParts.clockUnavailable && styles.gameSuffixUnavailable, compact && styles.compactGameText)}
                                        >
                                            {clockText}
                                        </span>
                                    ) : null}
                                </div>
                            ) : (
                                <span key="detail" data-testid="matchup-game-line" className={cx(styles.sideMetaClip, styles.detailText)}>{'\u00a0'}</span>
                            ),
                        ])}
                    </div>
                ) : null}
            </div>
        )
        block = (
            <div className={cx(styles.playerContent, compact && styles.playerContentCompact)} style={{ justifyContent: align }}>
                {mirror([<LineupAvatar key="avatar" player={player} onCourt={onCourt} />, text])}
            </div>
        )
    }

    const gameStarted = stats != null || isLive || matchup?.status === 'InProgress' || matchup?.status === 'Final'
    const missingLine = !stats && matchup?.hasLiveBox
    const score = (
        <PressButton key="score" className={cx(styles.scoreTarget, compact && styles.scoreTargetCompact, compact && (left ? styles.scoreTargetCompactLeft : styles.scoreTargetCompactRight))} onClick={onOpenDetails} disabled={!player || !onOpenDetails}
            aria-label={player ? `Score breakdown for ${player.displayName}` : 'Empty score'}>
            <FantasyScore value={player && gameStarted && !missingLine ? fpts ?? 0 : null}
                isLive={isLive} isFinal={isFinal} side={side} compact={compact} dense={dense} />
        </PressButton>
    )
    const body = (
        <PressButton key="body" className={cx(styles.playerBlock, compact && styles.playerBlockCompact, dense && styles.playerBlockDense)} style={{ alignItems: align }}
            onClick={onOpenPlayer} disabled={!player || !onOpenPlayer}
            aria-label={player ? `Open ${player.displayName} player profile` : emptySlotLabel(slotType)}>
            {block}
        </PressButton>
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
    compactTextWidth?: number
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
    onCourt,
    scoringSettings,
    teamMatchups,
    timezone,
    isExtraOppRow = false,
    compact = false,
    compactTextWidth,
    dense: shortViewport = false,
    motionDelay = 0,
    statColumns = null,
    onOpenDetails,
    onOpenPlayer,
    projections,
}: MatchupRowProps) {
    const chipColor = slotColor(slotType)
    const dense = shortViewport && !compact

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
            <div className={cx(styles.matchupRow, compact && styles.matchupRowCompact, dense && styles.matchupRowDense)}>
            <div className={cx(styles.rowSideLeft, compact && styles.rowSideLeftCompact, myActive && styles.sideActive, myActive && styles.sideActiveLeft, myActive && starterSlot && styles.starterActiveLeft, compact && myActive && styles.sideActiveLeftCompact)}>
                <PlayerSide
                    side="left"
                    player={myPlayer}
                    slotType={slotType}
                    placeholderOnly={isExtraOppRow}
                    hasGame={myPlayer?.nbaTeam ? playingTeams.has(myPlayer.nbaTeam) : false}
                    isLive={myIsLive}
                    onCourt={Boolean(myPlayer && onCourt?.has(myPlayer.playerId))}
                    stats={myStats}
                    fpts={myFpts}
                    isFinal={myIsFinal}
                    matchup={myPlayer?.nbaTeam ? teamMatchups.get(myPlayer.nbaTeam) : undefined}
                    timezone={timezone}
                    compact={compact}
                    compactTextWidth={compactTextWidth}
                    dense={dense}
                    statColumns={statColumns}
                    onOpenDetails={openDetails}
                    onOpenPlayer={myPlayer && onOpenPlayer ? () => onOpenPlayer(myPlayer) : undefined}
                    projection={!reserveSlot && myPlayer ? projections?.get(myPlayer.playerId) : undefined}
                />
            </div>

            <div
                className={cx(styles.slotChipCenter, compact && styles.slotChipCenterCompact)}
                style={{ backgroundColor: alpha(chipColor, 0.13), color: chipColor }}
                onClick={stopSlotLabelTap}
                aria-label={isExtraOppRow ? undefined : myPlayer
                    ? `${slotType} slot, ${myPlayer.displayName}`
                    : `Empty ${slotType} slot ${slotIndex + 1}`}
            >
                <span className={cx(styles.slotChipText, strongSlot && styles.slotChipTextStrong)}>
                    {isExtraOppRow ? '—' : slotType}
                </span>
            </div>

            <div className={cx(styles.rowSideRight, compact && styles.rowSideRightCompact, oppActive && styles.sideActive, oppActive && styles.sideActiveRight, oppActive && starterSlot && styles.starterActiveRight, compact && oppActive && styles.sideActiveRightCompact)}>
                <PlayerSide
                    side="right"
                    player={oppPlayer}
                    slotType={slotType}
                    placeholderOnly={false}
                    hasGame={oppPlayer?.nbaTeam ? playingTeams.has(oppPlayer.nbaTeam) : false}
                    isLive={oppIsLive}
                    onCourt={Boolean(oppPlayer && onCourt?.has(oppPlayer.playerId))}
                    stats={oppStats}
                    fpts={oppFpts}
                    isFinal={oppIsFinal}
                    matchup={oppPlayer?.nbaTeam ? teamMatchups.get(oppPlayer.nbaTeam) : undefined}
                    timezone={timezone}
                    compact={compact}
                    compactTextWidth={compactTextWidth}
                    dense={dense}
                    statColumns={statColumns}
                    onOpenDetails={openDetails}
                    onOpenPlayer={oppPlayer && onOpenPlayer ? () => onOpenPlayer(oppPlayer) : undefined}
                    projection={!reserveSlot && oppPlayer ? projections?.get(oppPlayer.playerId) : undefined}
                />
            </div>
            </div>
        </MotionView>
    )
}

export function sameMatchupRow(previous: MatchupRowProps, next: MatchupRowProps): boolean {
    if (previous.myPlayer !== next.myPlayer || previous.oppPlayer !== next.oppPlayer) return false
    if (previous.slotType !== next.slotType || previous.slotIndex !== next.slotIndex
        || previous.isExtraOppRow !== next.isExtraOppRow || previous.compact !== next.compact
        || previous.compactTextWidth !== next.compactTextWidth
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
    if (myId && previous.onCourt?.has(myId) !== next.onCourt?.has(myId)) return false
    if (oppId && previous.onCourt?.has(oppId) !== next.onCourt?.has(oppId)) return false
    if (!sameLiveStatLine(myId ? previous.liveStats.get(myId) : undefined, myId ? next.liveStats.get(myId) : undefined)) return false
    if (!sameLiveStatLine(oppId ? previous.liveStats.get(oppId) : undefined, oppId ? next.liveStats.get(oppId) : undefined)) return false
    if (myId && previous.projections?.get(myId) !== next.projections?.get(myId)) return false
    if (oppId && previous.projections?.get(oppId) !== next.projections?.get(oppId)) return false
    return true
}

export const MatchupRow = memo(MatchupRowImpl, sameMatchupRow)
