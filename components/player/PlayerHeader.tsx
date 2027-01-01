import { LockedAssetNotice, LockedActionExplanation } from '@/components/roster/LockedAssetNotice'
import type { AssetLock } from '@/lib/locked-assets'
import { Button } from '@/components/ui/Button'
import { PlayerDetailsLine } from './PlayerDetailsLine'
import { InjuryTag } from '@/components/InjuryTag'
import { useState, type ReactNode } from 'react'
import MaterialIcons from '@/components/ui/MaterialIcons'
import type { PlayerRosterStatus } from '@/lib/roster'
import { blockedActionProps } from '@/lib/a11y'
import { colors, controlSize, spacing } from '@/constants/tokens'
import { cx } from '@/lib/cx'
import styles from './PlayerHeader.module.css'
import { playerAgeDecimal, playerBirthdayAge } from '@/lib/player-context'
import { formatLeagueDate, resolveLeagueTimezone } from '@/lib/timezone'
import { useLeagueTimezone } from '@/hooks/use-league-timezone'
import { Sheet } from '@/components/ui/Sheet'
import { PlayerAvatar } from './PlayerAvatar'
import { getEligiblePositions } from '@/lib/players'
import { nbaDraftTeam } from '@/lib/nba-draft-teams'
import { isTaxiEligible } from '@pancake/core'

type PlayerHeaderPlayer = {
    display_name: string
    nba_team: string | null
    position: string | null
    eligible_positions: string[] | null
    jersey_number: string | null
    injury_status: string | null
    dynasty_rank: number | null
    dynasty_rank_source?: string | null
    dynasty_rank_fetched_at?: string | null
    headshot_url: string | null
    nba_id: string | null
    career_regular_season_games?: number | null
    birthdate?: string | null
    years_exp: number | null
    height_inches?: number | null
    weight_lb?: number | null
    draft_status?: string | null
    draft_year?: number | null
    draft_round?: number | null
    draft_overall_pick?: number | null
}

export type PlayerHeaderAction = {
    label: string
    onClick: () => void
    disabled: boolean
    busy: boolean
    'aria-label'?: string
    blockedReason?: string | null
}

export function playerSummaryLine(player: Pick<PlayerHeaderPlayer, 'birthdate' | 'years_exp'>) {
    const age = playerAgeDecimal(player.birthdate)
    const birthdayAge = playerBirthdayAge(player.birthdate)
    return [
        birthdayAge != null ? `Turns ${birthdayAge} today` : age != null ? `Age: ${age.toFixed(1)}` : null,
        player.years_exp === 0 ? 'Rookie' : player.years_exp != null ? `Yr ${player.years_exp + 1}` : null,
    ].filter(Boolean).join(' · ')
}

const SOURCE_LABELS: Record<string, { publisher: string; league: string; horizon: string }> = {
    'hashtagbasketball.com': { publisher: 'Hashtag Basketball', league: 'Points league', horizon: '5-season view' },
}

export function dynastyRankExplanation(source?: string | null, fetchedAt?: string | null, timezone?: string | null): { publisher: string; text: string } | null {
    if (!source) return null
    const known = SOURCE_LABELS[source]
    const publisher = known?.publisher ?? source
    const details = known
        ? `${known.publisher} publishes it for a ${known.league.toLowerCase()} using a ${known.horizon}.`
        : `Source: ${source}.`
    const fetched = fetchedAt ? Date.parse(fetchedAt) : NaN
    const updated = Number.isFinite(fetched) && fetched > 0
        ? ` Last updated ${formatLeagueDate(fetched, resolveLeagueTimezone(timezone))}.`
        : ''
    return { publisher, text: `${details} Pancake does not compute it.${updated}` }
}

type Props = {
    locks?: readonly AssetLock[]
    player: PlayerHeaderPlayer
    rosterStatus: PlayerRosterStatus | null
    ownTeamName?: string | null
    action?: PlayerHeaderAction | null
    backControl?: ReactNode
    leagueActive: boolean
    actionsReady?: boolean
    dropDisabled?: boolean
    onDrop?: () => void
    saved?: boolean
    saveDisabled?: boolean
    saveError?: string | null
    onRetrySaved?: () => void
    onToggleSave?: () => void
    reserveSave?: boolean
    compact?: boolean
    padX?: number
    detail?: ReactNode
}

export function playerBioLine(player: Pick<PlayerHeaderPlayer, 'height_inches' | 'weight_lb' | 'draft_status' | 'draft_year' | 'draft_round' | 'draft_overall_pick'>) {
    const height = player.height_inches != null ? `${Math.floor(player.height_inches / 12)}′${player.height_inches % 12}″` : null
    const weight = player.weight_lb != null ? `${player.weight_lb} lb` : null
    let draft: string | null = null
    if (player.draft_status === 'undrafted') {
        draft = 'Undrafted'
    } else if (player.draft_status === 'drafted' && player.draft_year != null && player.draft_round != null && player.draft_overall_pick != null) {
        const draftTeam = nbaDraftTeam(player.draft_year, player.draft_overall_pick)
        draft = draftTeam
            ? `${player.draft_year} draft ${draftTeam} RD ${player.draft_round} #${player.draft_overall_pick}`
            : `${player.draft_year} draft · Rd ${player.draft_round}, #${player.draft_overall_pick}`
    }
    return [[height, weight].filter(Boolean).join(', ') || null, draft].filter(Boolean).join(' · ')
}

export function taxiGamesLabel(yearsExp: number | null | undefined, careerGames: number | null | undefined, onTaxi: boolean, taxiSlots: number) {
    const eligible = isTaxiEligible(yearsExp ?? null, careerGames ?? null)
    if (taxiSlots <= 0 || (!eligible && !onTaxi)) return null
    if (careerGames == null) return 'Taxi: GP unknown'
    return `${eligible ? 'Taxi' : 'Taxi ineligible'}: ${careerGames} GP`
}

export function DynastyRankControl({ player }: { player: PlayerHeaderPlayer }) {
    const [rankOpen, setRankOpen] = useState(false)
    const timezone = useLeagueTimezone()
    const rank = player.dynasty_rank
    if (rank == null) return null
    const rankExplanation = dynastyRankExplanation(player.dynasty_rank_source, player.dynasty_rank_fetched_at, timezone)
    return (
        <>
            <button
                type="button"
                onClick={event => {
                    event.currentTarget.focus({ preventScroll: true })
                    setRankOpen(true)
                }}
                aria-label={`Dynasty rank #${rank}`}
                aria-haspopup="dialog"
                aria-description={rankExplanation?.text}
                data-testid="player-rank-control"
                className={styles.rankControl}
            >
                <span className={styles.summaryText}>{`Dynasty rank #${rank}`}</span>
                <MaterialIcons name="chevron-right" size={controlSize.icon.sm} aria-hidden color={colors.textMuted} />
            </button>
            <Sheet visible={rankOpen} onClose={() => setRankOpen(false)} title={`Dynasty rank #${rank}`}>
                <span className={styles.rankExplanation}>{rankExplanation?.text ?? 'This rank is stored from an unlabeled source.'}</span>
            </Sheet>
        </>
    )
}

export function PlayerSummaryRow({ player }: { player: PlayerHeaderPlayer }) {
    const summary = playerSummaryLine(player)
    const ranked = player.dynasty_rank != null
    if (!summary && !ranked) return null
    return (
        <div className={styles.summaryRow} data-testid="player-summary-row">
            {summary ? <span className={styles.summaryText} data-testid="player-summary-line">{summary}</span> : null}
            {summary && ranked ? <span className={styles.summaryText} data-testid="player-summary-separator"> · </span> : null}
            <DynastyRankControl player={player} />
        </div>
    )
}

export function playerAvailability(rosterStatus: Props['rosterStatus'], ownTeamName?: string | null) {
    const label = rosterStatus?.status === 'free_agent' ? 'Free agent'
        : rosterStatus?.status === 'on_waivers' ? 'On waivers'
        : rosterStatus?.status === 'mine' ? ownTeamName ?? 'On your roster'
        : rosterStatus?.status === 'taken' ? rosterStatus.ownerTeamName : null
    const onTaxi = (rosterStatus?.status === 'mine' || rosterStatus?.status === 'taken') && rosterStatus.isOnTaxi === true
    const tone = rosterStatus?.status === 'free_agent' ? colors.success
        : rosterStatus?.status === 'on_waivers' ? colors.warningDark
        : rosterStatus?.status === 'mine' ? colors.primaryDark : colors.textSecondary
    return { label: label && onTaxi ? `${label} · Taxi squad` : label, tone }
}

export function PlayerHeader({ locks = [], player, rosterStatus, ownTeamName, action, backControl,
    leagueActive, actionsReady = true, dropDisabled = false, onDrop, saved = false, saveDisabled = false,
    saveError = null, onRetrySaved, onToggleSave, reserveSave = false, compact = false,
    padX = spacing.none, detail }: Props) {
    const headshotSize = compact ? controlSize.avatar.md : controlSize.avatar.lg
    const eligiblePositions = getEligiblePositions(player)
    const showDrop = rosterStatus?.status === 'mine' && onDrop != null
    const busy = action?.busy || (!rosterStatus && leagueActive) || !actionsReady
    return (
        <div className={styles.header} style={{ paddingLeft: padX, paddingRight: padX }}>
            <div className={styles.identity}>
                {backControl}
                <div className={styles.avatarWrap}>
                    <PlayerAvatar name={player.display_name} nbaId={player.nba_id} birthdate={player.birthdate} size={headshotSize} />
                    <InjuryTag status={player.injury_status} avatarSize={headshotSize} />
                </div>
                <div className={styles.identityCopy}>
                    <span className={cx(styles.name, compact && styles.nameCompact)} aria-label={player.display_name}>{player.display_name}</span>
                    <div className={styles.metaRow} data-testid="player-position-line">
                        <PlayerDetailsLine team={player.nba_team} positions={eligiblePositions} jersey={player.jersey_number} />
                        <LockedAssetNotice locks={locks} />
                    </div>
                </div>
                {leagueActive ? (
                    <div className={styles.actionWrap} aria-busy={busy} data-testid="player-action-slot">
                        {onToggleSave ? (
                            <button
                                type="button"
                                onClick={onToggleSave}
                                disabled={saveDisabled}
                                aria-label={saved ? `Remove ${player.display_name} from saved list` : `Save ${player.display_name} to saved list`}
                                aria-pressed={saved}
                                className={styles.saveTarget}
                            >
                                <div className={cx(styles.saveBtn, saved && styles.saveBtnActive)}>
                                    <MaterialIcons
                                        name={saved ? 'bookmark' : 'bookmark-border'}
                                        size={18}
                                        color={saved ? colors.primaryDark : colors.textSecondary}
                                    />
                                </div>
                            </button>
                        ) : reserveSave ? <div className={styles.saveSpace} aria-hidden="true" data-testid="player-bookmark-space" /> : null}
                        {action ? (
                            <Button size="sm" title={action.label}
                                variant={action.blockedReason ? 'secondary' : 'primary'}
                                labelStyle={action.blockedReason ? { color: colors.textPlaceholder } : undefined}
                                onClick={action.onClick} disabled={action.disabled || action.busy}
                                aria-label={action['aria-label'] ?? `${action.label} ${player.display_name}`}
                                {...blockedActionProps(action.blockedReason ?? null, action.disabled || action.busy)} />
                        ) : <div className={styles.placeholder} aria-label={busy ? 'Loading player action' : 'No player action'} />}
                        {showDrop ? (
                            <LockedActionExplanation locks={locks} label={`Drop ${player.display_name}`} busy={Boolean(action?.busy || dropDisabled || !actionsReady)}>
                            <Button size="sm" title="Drop" variant="outline" onClick={onDrop}
                                disabled={action?.busy || dropDisabled || !actionsReady || locks.length > 0}
                                aria-label={`Drop ${player.display_name}`} /></LockedActionExplanation>
                        ) : null}
                    </div>
                ) : null}
            </div>
            {onToggleSave && saveError ? (
                <div role="alert" className={styles.saveError}>
                    {saveError}
                    {onRetrySaved ? <Button size="sm" variant="secondary" title="Retry saved players" onClick={onRetrySaved} /> : null}
                </div>
            ) : null}
            {detail}
        </div>
    )
}
