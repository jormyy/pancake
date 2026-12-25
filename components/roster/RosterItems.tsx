import { LockedAssetNotice } from '@/components/roster/LockedAssetNotice'
import { readAssetLocks } from '@/lib/locked-assets'
import { useLeagueTimezone } from '@/hooks/use-league-timezone'
import { PendingMutationBadge } from '@/components/PendingMutationBadge'
import { SectionBand } from '@/components/ui/SectionBand'
import { SwitchRow } from '@/components/ui/SwitchRow'
import { pickLabel, pickSpokenLabel } from '@/lib/picks'
import { pickSlotText } from '@/components/PickSlotText'
import { useUnsentFormUpdate } from '@/hooks/use-unsent-form-update'
import { isTaxiEligible } from '@pancake/core'
import { PlayerEligibilityContext } from '@/contexts/player-eligibility-context'
import { PlayerRowContent } from '@/components/player/PlayerRowContent'
import { TradePlayerLink, useTradePlayerNavigation } from '@/components/trades/TradePlayerLink'
import { memo, useContext, useEffect, useState, type ReactNode } from 'react'
import { alpha, colors, controlSize, spacing } from '@/constants/tokens'
import { cx } from '@/lib/cx'
import { TextField } from '@/components/ui/TextField'
import styles from './RosterItems.module.css'
import { slotColor } from '@/constants/positions'
import { isIREligible, RosterPlayer } from '@/lib/roster'
import { getEligiblePositions } from '@/lib/players'
import { TradePickItem } from '@/lib/trades'
import { claimResultDateLabel, scheduledClaimLabel, scheduledClaimRunAt, WaiverClaim } from '@/lib/waivers'
import { formatAvgPoints, formatStat } from '@/lib/format'
import { rosterLocation } from '@/lib/roster-capacity'

import { MotionPressable, MotionView } from '@/components/Motion'

export const ROSTER_SLOT_TAG_WIDTH = controlSize.minTouch
export const rosterActionDisabledStyle = { opacity: 0.5 }

export function RosterSlotTag({ slotType }: { slotType: string }) {
    const color = slotColor(slotType)

    const strong = slotType !== 'BE' && slotType !== 'TX'
    return (
        <div className={styles.slotTag} style={{ backgroundColor: alpha(color, 0.13) }}>
            <span className={cx(styles.slotTagText, strong && styles.slotTagTextStrong)} style={{ color }}>{slotType}</span>
        </div>
    )
}

export function RosterSectionBand({ label, detail, tone = 'default' }: { label: string; detail?: ReactNode; tone?: 'default' | 'taxi' | 'starters' }) {
    return <SectionBand label={label} detail={detail} tone={tone} />
}

function PlayerStats({ avgFpts, avgMinutes }: { avgFpts?: number; avgMinutes?: number | null }) {
    return <span className={styles.averages}>
        <span className={styles.fantasyPoints}>{formatAvgPoints(avgFpts ?? 0)} FP</span>
        {' · '}
        {`${formatStat(avgMinutes ?? 0)} mins`}
    </span>
}

function RosterPlayerContent({ item, avgFpts, avgMinutes, metadata }: { item: RosterPlayer; avgFpts?: number; avgMinutes?: number | null; metadata?: ReactNode }) {
    const player = item.players
    return <PlayerRowContent showTags lineupPin={item.lineupPin} locks={readAssetLocks(item)} name={player.display_name} nbaId={player.nba_id} team={player.nba_team} positions={getEligiblePositions(player)}
        birthdate={player.birthdate} yearsExp={player.years_exp} careerGames={player.career_regular_season_games}
        injuryStatus={player.injury_status} onTaxi={rosterLocation(item) === 'taxi'} metadata={metadata}
        stats={<PlayerStats avgFpts={avgFpts} avgMinutes={avgMinutes} />} />
}

export function RosterPlayerRow({ item, avgFpts, avgMinutes, leading, metadata, actions, stackedActions = false, onPress, onLongPress }: {
    item: RosterPlayer
    avgFpts?: number
    avgMinutes?: number | null
    leading?: ReactNode
    metadata?: ReactNode
    actions?: ReactNode
    stackedActions?: boolean
    onPress?: () => void
    onLongPress?: () => void
}) {
    const player = item.players
    const content = <>
        {leading}
        <RosterPlayerContent item={item} avgFpts={avgFpts} avgMinutes={avgMinutes} metadata={metadata} />
    </>
    return <div className={cx(styles.row, stackedActions && styles.stackedRow)}>
        {onPress ? <MotionPressable className={styles.rowMain} onPress={onPress} onLongPress={onLongPress}
            delayLongPress={400} accessibilityRole="button" accessibilityLabel={`Open ${player.display_name}`}>{content}</MotionPressable>
            : <div className={cx(styles.rowMain, stackedActions && styles.fullWidth)}>{content}</div>}
        {actions}
    </div>
}

export const RosterClaimItem = memo(function RosterClaimItem({
    claim,
    cancellingId,
    waiverMode = 'rolling',
    onCancel,
    onEditBid,
    onEditTaxi,
    onReorder,
    onTimeline,
}: {
    claim: WaiverClaim
    onTimeline?: () => void
    cancellingId: string | null
    waiverMode?: 'rolling' | 'faab'
    onCancel: (id: string) => void
    onEditTaxi?: (claim: WaiverClaim, toTaxi: boolean) => void
    onEditBid: (claim: WaiverClaim, bidAmount: number) => Promise<boolean | undefined>
    onReorder: (id: string, direction: 'up' | 'down') => void
}) {
    const timezone = useLeagueTimezone()
    const taxiSlots = useContext(PlayerEligibilityContext)
    const taxiEligible = taxiSlots > 0 && isTaxiEligible(claim.playerYearsExp ?? null, claim.playerCareerGames ?? null)
    const isPending = claim.status === 'pending'
    const editable = isPending && scheduledClaimRunAt(claim.processDate, timezone).getTime() > Date.now()
    const disabled = cancellingId !== null
    const usesFaab = waiverMode === 'faab'
    const openPlayer = useTradePlayerNavigation()
    const dropPlayer = claim.dropPlayerId && claim.dropPlayerName ? { playerId: claim.dropPlayerId, name: claim.dropPlayerName, nbaId: claim.dropPlayerNbaId } : null
    const [bidText, setBidText] = useState(String(claim.bidAmount ?? 0))
    useUnsentFormUpdate(editable && usesFaab && bidText !== String(claim.bidAmount ?? 0), 'pending claim bid')
    useEffect(() => {
        setBidText(String(claim.bidAmount ?? 0))
    }, [claim.bidAmount])
    const statusColor =
        claim.status === 'succeeded' ? colors.successDark
        : claim.status === 'pending' ? colors.info
        : colors.dangerDark
    const statusText = claim.status === 'pending'
        ? `Processes ${scheduledClaimLabel(claim.processDate, timezone)}`
        : `${claim.status === 'succeeded' ? 'Succeeded' : claim.status === 'failed_roster' ? 'Failed: roster full' : 'Failed: outbid'} · ${claimResultDateLabel(claim, timezone)}`
    return (

        <MotionView className={styles.claimRow} preset="rise">
            <div className={styles.claimTop}>
                <PendingMutationBadge rowId={claim.id} />
                <TradePlayerLink name={claim.playerName} nbaId={claim.playerNbaId} team={claim.playerTeam} positions={claim.playerPosition ? [claim.playerPosition] : []} injuryStatus={claim.playerInjuryStatus}
                    playerId={claim.playerId} yearsExp={claim.playerYearsExp} careerGames={claim.playerCareerGames}
                    stats={<div className={styles.claimStats}>
                        <span className={styles.metaClamp}>{[
                            claim.toTaxi ? 'To taxi' : claim.toIr ? 'To IR' : null,
                            usesFaab ? `Bid $${claim.bidAmount}` : null,
                        ].filter(Boolean).join(' · ')}</span>
                        <span className={styles.meta} style={{ color: statusColor }}>{statusText}</span>
                        {claim.failureReason ? <span className={styles.meta} style={{ color: colors.dangerDark }}>{claim.failureReason}</span> : null}
                    </div>} />
                <LockedAssetNotice locks={readAssetLocks(claim)} />
                {editable ? (
                    <MotionPressable
                        className={styles.actionButton}
                        onPress={() => onCancel(claim.id)}
                        disabled={disabled}
                        accessibilityRole="button"
                        accessibilityLabel={`Cancel claim for ${claim.playerName}`}
                    >
                        <span className={styles.actionButtonText}>Cancel</span>
                    </MotionPressable>
                ) : null}
            </div>
            {dropPlayer ? <button type="button" className={styles.claimDropLink} aria-label={`View ${dropPlayer.name} stats`}
                onClick={() => openPlayer(dropPlayer)}>
                <span className={styles.metaOneLine}>Drop <span className={styles.claimDropName}>{dropPlayer.name}</span></span>
            </button> : null}
            {onTimeline ? <MotionPressable onPress={onTimeline} accessibilityRole="button" accessibilityLabel="What happened?" className={styles.actionButton}>
                <span className={styles.actionButtonText}>What happened?</span>
            </MotionPressable> : null}
            {editable && taxiEligible && onEditTaxi ? <SwitchRow accessibilityLabel={`Place ${claim.playerName} on taxi`} value={claim.toTaxi ?? false} disabled={disabled}
                onValueChange={value => { if (value !== Boolean(claim.toTaxi)) onEditTaxi(claim, value) }} style={{ gap: spacing.sm }}>
                <span className={styles.meta}>Place on taxi</span>
            </SwitchRow> : null}
            {editable ? (
                <div className={styles.claimEditRow}>
                    {usesFaab ? (
                        <TextField
                            className={styles.claimBidInput}
                            value={bidText}
                            editable={!disabled}
                            onChangeText={(value) => {
                                if (/^\d*$/.test(value)) setBidText(value)
                            }}
                            keyboardType="numeric"
                            accessibilityLabel={`Bid for ${claim.playerName}`}
                        />
                    ) : null}
                    <MotionPressable
                        className={styles.miniButton}
                        disabled={disabled}
                        onPress={() => onReorder(claim.id, 'up')}
                        accessibilityRole="button"
                        accessibilityLabel={`Move ${claim.playerName} claim up`}
                    >
                        <span className={styles.actionButtonText}>↑</span>
                    </MotionPressable>
                    <MotionPressable
                        className={styles.miniButton}
                        disabled={disabled}
                        onPress={() => onReorder(claim.id, 'down')}
                        accessibilityRole="button"
                        accessibilityLabel={`Move ${claim.playerName} claim down`}
                    >
                        <span className={styles.actionButtonText}>↓</span>
                    </MotionPressable>
                    {usesFaab ? (
                        <MotionPressable
                            className={styles.miniButton}
                        disabled={disabled}
                            onPress={async () => {
                                const submitted = bidText
                                const amount = Math.max(0, parseInt(submitted || '0', 10) || 0)
                                if (await onEditBid(claim, amount)) setBidText(value => value === submitted ? String(amount) : value)
                            }}
                            accessibilityRole="button"
                            accessibilityLabel={`Save bid for ${claim.playerName}`}
                        >
                            <span className={styles.actionButtonText}>Save</span>
                        </MotionPressable>
                    ) : null}
                </div>
            ) : null}
        </MotionView>
    )
})

export const RosterPickItem = memo(function RosterPickItem({
    pick,
    myTeamName,
}: {
    pick: TradePickItem
    myTeamName: string
}) {
    const isOwn = pick.originalTeamName === myTeamName
    const locks = readAssetLocks(pick)
    return (
        <div className={styles.wrap}><MotionView className={styles.row} preset="rise">
            <div className={styles.pickCircle}>
                <span className={styles.pickCircleText}>
                    &apos;{String(pick.seasonYear).slice(2)}
                </span>
            </div>
            <div className={styles.info}>
                <div className={styles.nameLine}>
                    <span className={styles.name} aria-label={pickSpokenLabel(pick)}>
                        {pickLabel(pick.seasonYear, pick.round)}{pickSlotText(pick)}
                    </span>
                    <LockedAssetNotice locks={locks} />
                </div>
                {!isOwn ? (
                    <span className={styles.meta}>via {pick.originalTeamName}</span>
                ) : null}
            </div>
        </MotionView></div>
    )
})

export const RosterPlayerItem = memo(function RosterPlayerItem({
    item,
    slotType,
    togglingId,
    taxiingId,
    droppingId,
    avgFpts,
    avgMinutes,
    onPress,
    onLongPress,
    onToggleIR,
    allowIR = true,
}: {
    item: RosterPlayer
    slotType: string
    togglingId: string | null
    taxiingId: string | null
    droppingId: string | null
    avgFpts?: number
    avgMinutes?: number | null
    onPress: (item: RosterPlayer) => void
    onLongPress: (item: RosterPlayer) => void
    onToggleIR: (item: RosterPlayer) => void
    allowIR?: boolean
}) {
    const player = item.players
    const isBusy = togglingId === item.id || taxiingId === item.id || droppingId === item.id
    const onIr = rosterLocation(item) === 'ir'

    const locks = readAssetLocks(item)
    return (
        <div className={styles.wrap}><RosterPlayerRow item={item} avgFpts={avgFpts} avgMinutes={avgMinutes}
            leading={<><RosterSlotTag slotType={slotType} /><PendingMutationBadge rowId={player.id} /></>}
            onPress={() => onPress(item)} onLongPress={locks.length ? undefined : () => onLongPress(item)} actions={<>
            {(onIr || allowIR && isIREligible(player.injury_status)) ? (
                <div className={styles.rowActions}>
                    <MotionPressable
                        className={styles.rosterActionTarget}
                        onPress={() => onToggleIR(item)}
                        disabled={isBusy || locks.length > 0}
                        accessibilityRole="button"
                        accessibilityLabel={`${onIr ? 'Activate' : 'Move'} ${player.display_name}${onIr ? '' : ' to IR'}`}
                    >
                        <div className={cx(styles.rosterAction, onIr && styles.irButtonActive)}>
                            <span className={cx(styles.actionButtonText, onIr && styles.actionButtonTextActive)}>
                                {onIr ? 'Activate' : 'IR'}
                            </span>
                        </div>
                    </MotionPressable>
                </div>
            ) : null}
        </>} /></div>
    )
})

export const ReadOnlyRosterPlayerItem = memo(function ReadOnlyRosterPlayerItem({
    item,
    avgFpts,
    avgMinutes,
    onPress,
}: {
    item: RosterPlayer
    avgFpts?: number
    avgMinutes?: number | null
    onPress: () => void
}) {
    const player = item.players

    return (
        <MotionPressable
            className={styles.row}
            onPress={onPress}
            accessibilityRole="button"
            accessibilityLabel={`Open ${player.display_name}`}
        >
            <PendingMutationBadge rowId={player.id} />
                <RosterPlayerContent item={item} avgFpts={avgFpts} avgMinutes={avgMinutes} />
            <span className={styles.chevron} aria-hidden>›</span>
        </MotionPressable>
    )
})

export const TaxiPlayerItem = memo(function TaxiPlayerItem({
    item,
    taxiingId,
    avgFpts,
    avgMinutes,
    onPress,
    onToggleTaxi,
}: {
    item: RosterPlayer
    taxiingId: string | null
    avgFpts?: number
    avgMinutes?: number | null
    onPress: (item: RosterPlayer) => void
    onToggleTaxi: (item: RosterPlayer) => void
}) {
    const player = item.players

    const locks = readAssetLocks(item)
    return (
        <div className={styles.wrap}><div className={styles.row}>
            <MotionPressable
                className={styles.rowMain}
                onPress={() => onPress(item)}
                accessibilityRole="button"
                accessibilityLabel={`Open ${player.display_name}`}
            >
                <RosterSlotTag slotType="TX" />
                <PendingMutationBadge rowId={player.id} />
                <RosterPlayerContent item={item} avgFpts={avgFpts} avgMinutes={avgMinutes} />
            </MotionPressable>

            <MotionPressable
                className={styles.rosterActionTarget}
                onPress={() => onToggleTaxi(item)}
                disabled={taxiingId === item.id || locks.length > 0}
                accessibilityRole="button"
                accessibilityLabel={`Activate ${player.display_name}`}
                accessibilityState={{ disabled: taxiingId === item.id || locks.length > 0 }}
            >
                <div className={cx(styles.rosterAction, styles.taxiButtonActive)}>
                    <span className={cx(styles.actionButtonText, styles.actionButtonTextActive)}>Activate</span>
                </div>
            </MotionPressable>
        </div></div>
    )
})
