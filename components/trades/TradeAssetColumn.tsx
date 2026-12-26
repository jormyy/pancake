import { orderTradeAssets, tradeRosterAssetOrder } from '@/lib/trade-assets'
import { AssetSelectionRow, LockedAssetNotice } from '@/components/roster/LockedAssetNotice'
import { type AssetLock } from '@/lib/locked-assets'
import { useScreenView } from '@/hooks/use-screen-view'
import { screenScope } from '@/lib/cache/screen-scope'
import type { RosterView } from '@/lib/cache/view-types'
import { useAuth } from '@/hooks/use-auth'
import { useLeagueContext } from '@/contexts/league-context'
import { pickLabel, pickSpokenLabel } from '@/lib/picks'
import { pickSlotText } from '@/components/PickSlotText'
import { TradePlayerLink } from '@/components/trades/TradePlayerLink'
import MaterialIcons from '@/components/ui/MaterialIcons'
import { colors } from '@/constants/tokens'
import { cx } from '@/lib/cx'
import { yearShort } from '@/lib/format'
import { getEligiblePositions } from '@/lib/players'
import { playerSeasonContextText } from '@/lib/player-context'
import type { RosterPlayer } from '@/lib/roster'
import { readTradeAssetLocks, type TradePickItem } from '@/lib/trades'
import styles from './TradeAssetColumn.module.css'

function PlayerRow({
    player,
    avgFpts,
    avgMinutes,
    selected,
    blocked,
    locks,
    checking,
    onToggle,
    'data-testid': testId,
}: {
    player: RosterPlayer
    avgFpts?: number
    avgMinutes?: number | null
    selected: boolean
    blocked: boolean
    locks: AssetLock[]
    checking: boolean
    onToggle: () => void
    'data-testid'?: string
}) {
    const p = player.players
    const positions = getEligiblePositions(p)
    const disabled = checking || locks.length > 0 || blocked && !selected
    const statText = playerSeasonContextText({
        yearsExp: p.years_exp,
        avgFantasyPoints: avgFpts ?? null,
        avgMinutesPlayed: avgMinutes ?? null,
    })

    return (
        <div className={cx(styles.playerRow, selected && styles.playerRowSelected)}>
            <TradePlayerLink compact showTags playerId={p.id} name={p.display_name} nbaId={p.nba_id} team={p.nba_team} positions={positions}
                birthdate={p.birthdate} yearsExp={p.years_exp} careerGames={p.career_regular_season_games} injuryStatus={p.injury_status}
                stats={<span className={cx(styles.playerContext, styles.oneLine)}>{blocked && !selected ? 'Already routed' : statText}</span>} />
            <LockedAssetNotice locks={locks} />
            <AssetSelectionRow locks={locks} className={cx(styles.playerAction, disabled && styles.playerActionDisabled)}
                onClick={onToggle} disabled={disabled}
                accessibilityState={{ selected, disabled }} aria-pressed={selected}
                label={`${selected ? 'Remove' : 'Add'} ${p.display_name} ${selected ? 'from' : 'to'} trade`}
                data-testid={testId} id={testId}>
                <span className={styles.playerActionText}>{selected ? 'Remove' : 'Add'}</span>
            </AssetSelectionRow>
        </div>
    )
}

function PickRow({
    pick,
    selected,
    blocked,
    locks,
    checking,
    onToggle,
    'data-testid': testId,
}: {
    pick: TradePickItem
    selected: boolean
    blocked: boolean
    locks: AssetLock[]
    checking: boolean
    onToggle: () => void
    'data-testid'?: string
}) {
    const action = selected ? 'Remove' : 'Select'
    return (
        <div className={styles.pickRowFrame}><AssetSelectionRow locks={locks}
            className={cx(styles.playerRow, selected && styles.playerRowSelected)}
            onClick={onToggle}
            disabled={checking || locks.length > 0 || blocked && !selected}
            accessibilityState={{ disabled: checking || locks.length > 0 || blocked && !selected }}
            label={`${action} ${pickSpokenLabel(pick)} pick via ${pick.originalTeamName} for trade`}
            data-testid={testId}
            id={testId}
        >
            <div className={cx(styles.pickCircle, selected && styles.pickCircleSelected)}>
                <span className={styles.pickCircleText}>{yearShort(pick.seasonYear)}</span>
            </div>
            <div className={styles.playerInfo}>
                <div className={styles.pickTitle}>
                    <span className={cx(styles.playerName, selected && styles.playerNameSelected)} style={{ WebkitLineClamp: 2 }}>{pickLabel(pick.seasonYear, pick.round)}{pickSlotText(pick)}</span>
                    <LockedAssetNotice locks={locks} />
                </div>
                <span className={styles.playerMeta}>via {pick.originalTeamName}</span>
                {blocked && !selected ? <span className={styles.playerContext}>Already routed</span> : null}
            </div>
            {selected && (
                <div className={styles.removeBadge} aria-hidden>
                    <MaterialIcons name="remove" size={18} color={colors.textWhite} />
                </div>
            )}
        </AssetSelectionRow></div>
    )
}

export function TradeAssetColumn({
    memberId,
    roster,
    picks,
    avgMap,
    avgStatsMap,
    selectedPlayerIds,
    selectedPickIds,
    blockedPlayerIds,
    blockedPickIds,
    onTogglePlayer,
    onTogglePick,
    emptyText,
    testIdPrefix,
}: {
    memberId?: string
    roster: RosterPlayer[]
    picks: TradePickItem[]
    avgMap: Map<string, number>
    avgStatsMap: Map<string, { avg_minutes_played: number | null }>
    selectedPlayerIds: Set<string>
    selectedPickIds: Set<string>
    blockedPlayerIds?: ReadonlySet<string>
    blockedPickIds?: ReadonlySet<string>
    onTogglePlayer: (id: string) => void
    onTogglePick: (id: string) => void
    emptyText: string
    testIdPrefix?: string
}) {
    const { user } = useAuth()
    const { current, currentLeague } = useLeagueContext()
    const ownAssets = memberId === current?.id
    const locksView = useScreenView<RosterView>(ownAssets && user && current && currentLeague
        ? screenScope('roster', currentLeague.id, current.id, {}, user.id) : null)
    const checking = ownAssets && !locksView.data
    const locks = readTradeAssetLocks(locksView.data)
    const locksFor = (kind: AssetLock['assetKind'], id: string) => locks.filter(lock => lock.assetKind === kind && lock.assetId === id)

    return (
        <div className={styles.column}>
            {roster.length === 0 ? (
                <span className={styles.emptyRowText}>{emptyText}</span>
            ) : (
                orderTradeAssets(roster, tradeRosterAssetOrder).map((rp) => (
                    <PlayerRow
                        key={rp.id}
                        player={rp}
                        checking={checking}
                        locks={locksFor('player', rp.players.id)}
                        avgFpts={avgMap.get(rp.players.id)}
                        avgMinutes={avgStatsMap.get(rp.players.id)?.avg_minutes_played}
                        selected={selectedPlayerIds.has(rp.players.id)}
                        blocked={blockedPlayerIds?.has(rp.players.id) ?? false}
                        onToggle={() => onTogglePlayer(rp.players.id)}
                        data-testid={testIdPrefix ? `${testIdPrefix}-player-${rp.players.id}` : undefined}
                    />
                ))
            )}

            {picks.length > 0 ? (
                <>
                    <span className={styles.subSectionLabel}>DRAFT PICKS</span>
                    {orderTradeAssets(picks).map((pick) => (
                        <PickRow
                            key={pick.pickId}
                            pick={pick}
                            checking={checking}
                            locks={locksFor('pick', pick.pickId)}
                            selected={selectedPickIds.has(pick.pickId)}
                            blocked={blockedPickIds?.has(pick.pickId) ?? false}
                            onToggle={() => onTogglePick(pick.pickId)}
                            data-testid={testIdPrefix ? `${testIdPrefix}-pick-${pick.pickId}` : undefined}
                        />
                    ))}
                </>
            ) : null}
        </div>
    )
}
