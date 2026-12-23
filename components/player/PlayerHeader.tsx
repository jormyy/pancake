import { LockedAssetNotice, LockedActionExplanation } from '@/components/roster/LockedAssetNotice'
import type { AssetLock } from '@/lib/locked-assets'
import { Button } from '@/components/ui/Button'
import { PlayerDetailsLine } from './PlayerDetailsLine'
import { InjuryTag } from '@/components/InjuryTag'
import { View, Text, StyleSheet, Pressable } from 'react-native'
import { useState, type ReactNode } from 'react'
import MaterialIcons from '@expo/vector-icons/MaterialIcons'
import type { PlayerRosterStatus } from '@/lib/roster'
import { blockedActionProps } from '@/lib/a11y'
import { borderWidth, colors, controlSize, fontWeight, radii, spacing, textStyles, typeScale } from '@/constants/tokens'
import { playerAgeDecimal, playerBirthdayAge } from '@/lib/player-context'
import { formatLeagueDate, resolveLeagueTimezone } from '@/lib/timezone'
import { useLeagueTimezone } from '@/hooks/use-league-timezone'
import { Sheet } from '@/components/ui/Sheet'
import { PlayerAvatar } from './PlayerAvatar'
import { getEligiblePositions } from '@/lib/players'
import { nbaDraftTeam } from '@/lib/nba-draft-teams'
import { isTaxiEligible } from '@pancake/core'

const rankTouchPadding = (controlSize.minTouch - textStyles.rowTitle.lineHeight) / 2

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
    onPress: () => void
    disabled: boolean
    busy: boolean
    accessibilityLabel?: string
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
    onToggleSave?: () => void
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
            <Pressable
                onPress={() => setRankOpen(true)}
                accessibilityRole="button"
                accessibilityLabel={`Dynasty rank #${rank}`}
                accessibilityHint={rankExplanation?.text}
                testID="player-rank-control"
                style={styles.rankControl}
            >
                <Text style={styles.summaryText} numberOfLines={1}>{`Dynasty rank #${rank}`}</Text>
            </Pressable>
            <Sheet visible={rankOpen} onClose={() => setRankOpen(false)} title={`Dynasty rank #${rank}`}>
                <Text style={styles.rankExplanation}>{rankExplanation?.text ?? 'This rank is stored from an unlabeled source.'}</Text>
            </Sheet>
        </>
    )
}

export function PlayerSummaryRow({ player }: { player: PlayerHeaderPlayer }) {
    const summary = playerSummaryLine(player)
    const ranked = player.dynasty_rank != null
    if (!summary && !ranked) return null
    return (
        <View style={styles.summaryRow} testID="player-summary-row">
            {summary ? <Text style={styles.summaryText} numberOfLines={1} testID="player-summary-line">{summary}</Text> : null}
            {summary && ranked ? <Text style={styles.summaryText} testID="player-summary-separator"> · </Text> : null}
            <DynastyRankControl player={player} />
        </View>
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
    saveError = null, onToggleSave, compact = false,
    padX = spacing.none, detail }: Props) {
    const headshotSize = compact ? controlSize.avatar.md : controlSize.avatar.lg
    const eligiblePositions = getEligiblePositions(player)
    const showDrop = rosterStatus?.status === 'mine' && onDrop != null
    const busy = action?.busy || (!rosterStatus && leagueActive) || !actionsReady
    return (
        <View style={[styles.header, { paddingHorizontal: padX }]}>
            <View style={styles.identity}>
                {backControl}
                <View style={styles.avatarWrap}>
                    <PlayerAvatar name={player.display_name} nbaId={player.nba_id} birthdate={player.birthdate} size={headshotSize} />
                    <InjuryTag status={player.injury_status} avatarSize={headshotSize} />
                </View>
                <View style={styles.identityCopy}>
                    <Text style={[styles.name, compact && styles.nameCompact]} accessibilityLabel={player.display_name}>{player.display_name}</Text>
                    <View style={styles.metaRow} testID="player-position-line">
                        <PlayerDetailsLine team={player.nba_team} positions={eligiblePositions} jersey={player.jersey_number} />
                        <LockedAssetNotice locks={locks} />
                    </View>
                </View>
                {leagueActive ? (
                    <View style={styles.actionWrap} aria-busy={busy} accessibilityState={{ busy }} testID="player-action-slot">
                        {onToggleSave ? (
                            <Pressable
                                onPress={onToggleSave}
                                disabled={saveDisabled}
                                accessibilityRole="button"
                                accessibilityLabel={saved ? `Remove ${player.display_name} from saved list` : `Save ${player.display_name} to saved list`}
                                accessibilityState={{ selected: saved, disabled: saveDisabled }}
                                style={styles.saveTarget}
                            >
                                <View style={[styles.saveBtn, saved && styles.saveBtnActive]}>
                                    <MaterialIcons
                                        name={saved ? 'bookmark' : 'bookmark-border'}
                                        size={18}
                                        color={saved ? colors.primaryDark : colors.textSecondary}
                                    />
                                </View>
                            </Pressable>
                        ) : null}
                        {action ? (
                            <Button size="sm" title={action.label}
                                variant={action.blockedReason ? 'secondary' : 'primary'}
                                labelStyle={action.blockedReason ? { color: colors.textPlaceholder } : undefined}
                                onPress={action.onPress} disabled={action.disabled || action.busy}
                                accessibilityLabel={action.accessibilityLabel ?? `${action.label} ${player.display_name}`}
                                {...blockedActionProps(action.blockedReason ?? null, action.disabled || action.busy)} />
                        ) : <View style={styles.placeholder} accessibilityLabel={busy ? 'Loading player action' : 'No player action'} />}
                        {showDrop ? (
                            <LockedActionExplanation locks={locks} label={`Drop ${player.display_name}`} busy={Boolean(action?.busy || dropDisabled || !actionsReady)}>
                            <Button size="sm" title="Drop" variant="outline" onPress={onDrop}
                                disabled={action?.busy || dropDisabled || !actionsReady || locks.length > 0}
                                accessibilityLabel={`Drop ${player.display_name}`} /></LockedActionExplanation>
                        ) : null}
                    </View>
                ) : null}
            </View>
            {onToggleSave && saveError ? <Text accessibilityRole="alert" style={styles.saveError}>{saveError}</Text> : null}
            {detail}
        </View>
    )
}

const styles = StyleSheet.create({
    header: {
        gap: spacing.xs,
        paddingVertical: spacing.sm,
        backgroundColor: colors.bgCard,
        borderBottomWidth: borderWidth.thin,
        borderBottomColor: colors.borderLight,
    },
    identity: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: controlSize.field.md },
    avatarWrap: { flexShrink: 0 },
    identityCopy: { flex: 1, minWidth: 0, gap: spacing.xxs },
    name: { ...textStyles.pageTitle, flexShrink: 1 },
    nameCompact: { ...textStyles.rowTitle, ...typeScale.title },
    metaRow: { flexDirection: 'row', flexWrap: 'nowrap', alignItems: 'center', gap: spacing.xs, minHeight: textStyles.body.lineHeight },
    summaryRow: { flexDirection: 'row', flexWrap: 'nowrap', alignItems: 'baseline' },
    summaryText: { ...textStyles.rowTitle, color: colors.textSecondary, flexShrink: 1 },
    rankControl: { flexShrink: 1, paddingVertical: rankTouchPadding, marginVertical: -rankTouchPadding },
    rankExplanation: { ...textStyles.body, color: colors.textSecondary },
    actionWrap: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minWidth: controlSize.minTouch * 2, minHeight: controlSize.minTouch, flexShrink: 0, justifyContent: 'flex-end' },
    placeholder: { height: controlSize.button.sm.height, width: controlSize.minTouch * 2, backgroundColor: colors.bgMuted, borderRadius: radii.md },
    saveTarget: { width: controlSize.minTouch, height: controlSize.minTouch, alignItems: 'center', justifyContent: 'center' },
    saveBtn: {
        width: spacing['3xl'] + spacing.md,
        height: spacing['3xl'] + spacing.md,
        borderRadius: radii.md,
        borderCurve: 'continuous' as const,
        backgroundColor: colors.transparent,
        borderWidth: borderWidth.thin,
        borderColor: colors.borderLight,
        alignItems: 'center',
        justifyContent: 'center',
    },
    saveBtnActive: { backgroundColor: colors.primaryLight, borderColor: colors.primaryBorder },
    saveError: { ...typeScale.small, color: colors.dangerDark, fontWeight: fontWeight.semibold },
})
