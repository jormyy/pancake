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
import { useLeagueContext } from '@/contexts/league-context'
import { PlayerEligibilityContext } from '@/contexts/player-eligibility-context'
import { PlayerRowContent } from '@/components/player/PlayerRowContent'
import { TradePlayerLink, useTradePlayerNavigation } from '@/components/trades/TradePlayerLink'
import { memo, useContext, useState, type ReactNode, type Ref } from 'react'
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

import { PressButton, MotionView } from '@/components/Motion'

export const ROSTER_SLOT_TAG_WIDTH = controlSize.minTouch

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
    return <PlayerRowContent showTags lineupPin={item.lineupPin} name={player.display_name} nbaId={player.nba_id} team={player.nba_team} positions={getEligiblePositions(player)}
        birthdate={player.birthdate} yearsExp={player.years_exp} careerGames={player.career_regular_season_games}
        injuryStatus={player.injury_status} onTaxi={rosterLocation(item) === 'taxi'} metadata={metadata}
        stats={<PlayerStats avgFpts={avgFpts} avgMinutes={avgMinutes} />} />
}

export function RosterPlayerRow({ item, avgFpts, avgMinutes, leading, metadata, actions, stackedActions = false, onClick, onLongPress }: {
    item: RosterPlayer
    avgFpts?: number
    avgMinutes?: number | null
    leading?: ReactNode
    metadata?: ReactNode
    actions?: ReactNode
    stackedActions?: boolean
    onClick?: () => void
    onLongPress?: () => void
}) {
    const player = item.players
    const content = <>
        {leading}
        <RosterPlayerContent item={item} avgFpts={avgFpts} avgMinutes={avgMinutes} metadata={metadata} />
    </>
    return <div className={cx(styles.row, stackedActions && styles.stackedRow)}>
        {onClick ? <PressButton className={styles.rowMain} onClick={onClick} onLongPress={onLongPress}
            delayLongPress={400} role="button" aria-label={`Open ${player.display_name}`}>{content}</PressButton>
            : <div className={cx(styles.rowMain, stackedActions && styles.fullWidth)}>{content}</div>}
        <LockedAssetNotice locks={readAssetLocks(item)} />
        {actions}
    </div>
}

export const RosterClaimItem = memo(function RosterClaimItem({
    claim,
    bidRef,
    cancellingId,
    waiverMode = 'rolling',
    onCancel,
    onEditBid,
    onEditTaxi,
    onReorder,
    onTimeline,
}: {
    claim: WaiverClaim
    bidRef?: Ref<HTMLInputElement>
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
    // The whole queue is locked, but only the claim being changed should dim.
    const disabled = cancellingId !== null
    const disabledOpacity = cancellingId === claim.id ? undefined : 1
    const usesFaab = waiverMode === 'faab'
    const openPlayer = useTradePlayerNavigation()
    const dropPlayer = claim.dropPlayerId && claim.dropPlayerName ? { playerId: claim.dropPlayerId, name: claim.dropPlayerName, nbaId: claim.dropPlayerNbaId } : null
    const { current, currentLeague } = useLeagueContext()
    const savedBid = String(claim.bidAmount ?? 0)
    const bidKey = editable && usesFaab
        ? JSON.stringify([currentLeague?.id, current?.id, claim.id, savedBid])
        : null
    // Activity reconnects effects on tab return even when the saved bid hasn't changed.
    const initialBid = { key: bidKey, text: savedBid, dirty: false }
    const [bid, setBid] = useState(initialBid)
    if (bid.key !== bidKey) setBid(initialBid)
    useUnsentFormUpdate(bid.dirty, 'pending claim bid')
    const statusColor =
        claim.status === 'succeeded' ? colors.successDark
        : claim.status === 'pending' ? colors.info
        : colors.dangerDark
    const statusText = claim.status === 'pending'
        ? `Processes ${scheduledClaimLabel(claim.processDate, timezone)}`
        : `${claim.status === 'succeeded' ? 'Succeeded' : claim.status === 'failed_roster' ? 'Failed: roster full' : 'Failed: outbid'} · ${claimResultDateLabel(claim, timezone)}`
    const dropLink = dropPlayer ? <button type="button" className={isPending ? styles.claimDropLink : styles.resultDropLink}
        aria-label={`View ${dropPlayer.name} stats`} onClick={() => openPlayer(dropPlayer)}>
        {isPending ? <span className={styles.metaOneLine}>Drop <span className={styles.claimDropName}>{dropPlayer.name}</span></span> : <>
            <span className={styles.meta}>Drop</span>
            <span className={cx(styles.meta, styles.claimDropName)}>{dropPlayer.name}</span>
        </>}
    </button> : null
    return (
        <MotionView className={cx(styles.claimRow, !isPending && styles.resultRow)} preset="rise">
            <div className={styles.claimTop}>
                <PendingMutationBadge rowId={claim.id} />
                <TradePlayerLink name={claim.playerName} nbaId={claim.playerNbaId} team={claim.playerTeam} positions={claim.playerPosition ? [claim.playerPosition] : []} injuryStatus={claim.playerInjuryStatus}
                    playerId={claim.playerId} yearsExp={claim.playerYearsExp} careerGames={claim.playerCareerGames}
                    stats={<div className={styles.claimStats}>
                        <span className={isPending ? styles.metaClamp : styles.meta}>{[
                            claim.toTaxi ? 'To taxi' : claim.toIr ? 'To IR' : null,
                            usesFaab ? `Bid $${claim.bidAmount}` : null,
                        ].filter(Boolean).join(' · ')}</span>
                        <span className={styles.meta} style={{ color: statusColor }}>{statusText}</span>
                        {claim.failureReason ? <span className={styles.meta} style={{ color: colors.dangerDark }}>{claim.failureReason}</span> : null}
                    </div>} />
                <LockedAssetNotice locks={readAssetLocks(claim)} />
                {editable ? (
                    <PressButton
                        className={styles.actionButton}
                        onClick={() => onCancel(claim.id)}
                        disabled={disabled}
                        disabledOpacity={disabledOpacity}
                        role="button"
                        aria-label={`Cancel claim for ${claim.playerName}`}
                    >
                        <span className={styles.actionButtonText}>Cancel</span>
                    </PressButton>
                ) : null}
                {!isPending && dropLink}
            </div>
            {isPending && dropLink}
            {onTimeline ? <PressButton onClick={onTimeline} role="button" aria-label="What happened?" className={styles.actionButton}>
                <span className={styles.actionButtonText}>What happened?</span>
            </PressButton> : null}
            {editable && taxiEligible && onEditTaxi ? <SwitchRow aria-label={`Place ${claim.playerName} on taxi`} value={claim.toTaxi ?? false} disabled={disabled}
                onValueChange={value => { if (value !== Boolean(claim.toTaxi)) onEditTaxi(claim, value) }} style={{ gap: spacing.sm }}>
                <span className={styles.meta}>Place on taxi</span>
            </SwitchRow> : null}
            {editable ? (
                <div className={styles.claimEditRow}>
                    {usesFaab ? (
                        <TextField
                            ref={bidRef}
                            className={styles.claimBidInput}
                            value={bid.text}
                            readOnly={disabled}
                            onChange={(value) => {
                                if (/^\d*$/.test(value)) setBid({ ...bid, text: value, dirty: value !== savedBid })
                            }}
                            inputMode="numeric"
                            aria-label={`Bid for ${claim.playerName}`}
                        />
                    ) : null}
                    <PressButton
                        className={styles.miniButton}
                        disabled={disabled}
                        disabledOpacity={disabledOpacity}
                        onClick={() => onReorder(claim.id, 'up')}
                        role="button"
                        aria-label={`Move ${claim.playerName} claim up`}
                    >
                        <span className={styles.actionButtonText}>↑</span>
                    </PressButton>
                    <PressButton
                        className={styles.miniButton}
                        disabled={disabled}
                        disabledOpacity={disabledOpacity}
                        onClick={() => onReorder(claim.id, 'down')}
                        role="button"
                        aria-label={`Move ${claim.playerName} claim down`}
                    >
                        <span className={styles.actionButtonText}>↓</span>
                    </PressButton>
                    {usesFaab ? (
                        <PressButton
                            className={styles.miniButton}
                            disabled={disabled}
                            disabledOpacity={disabledOpacity}
                            onClick={async () => {
                                const amount = Math.max(0, parseInt(bid.text || '0', 10) || 0)
                                if (await onEditBid(claim, amount)) {
                                    setBid(latest => latest === bid
                                        ? { ...bid, text: String(amount), dirty: false }
                                        : latest)
                                }
                            }}
                            role="button"
                            aria-label={`Save bid for ${claim.playerName}`}
                        >
                            <span className={styles.actionButtonText}>Save</span>
                        </PressButton>
                    ) : null}
                </div>
            ) : null}
        </MotionView>
    )
})

export const RosterPickItem = memo(function RosterPickItem({
    pick,
    myTeamName,
    onRequest,
    requestRef,
}: {
    pick: TradePickItem
    myTeamName: string
    onRequest?: () => void
    requestRef?: (button: HTMLButtonElement | null) => void
}) {
    const isOwn = pick.originalTeamName === myTeamName
    const locks = readAssetLocks(pick)
    const requestable = onRequest && !locks.length
    const label = pickSpokenLabel(pick)
    // A native button only takes phrasing content. Keep the read-only row's layout and lock control separate.
    const Group = requestable ? 'span' : 'div'
    const contents = <>
        <Group className={styles.pickCircle} aria-hidden>
            <span className={styles.pickCircleText}>&apos;{String(pick.seasonYear).slice(2)}</span>
        </Group>
        <Group className={styles.info}>
            <Group className={styles.nameLine}>
                <span className={styles.name} aria-label={requestable ? undefined : label}>
                    {pickLabel(pick.seasonYear, pick.round)}{pickSlotText(pick)}
                </span>
                {locks.length > 0 ? <LockedAssetNotice locks={locks} /> : null}
            </Group>
            {!isOwn ? <span className={styles.meta}>via {pick.originalTeamName}</span> : null}
        </Group>
    </>
    return <MotionView className={styles.wrap} preset="rise">
        {requestable ? (
            <button type="button" className={styles.requestPick} onClick={onRequest} ref={requestRef}
                aria-label={`Request ${label}${isOwn ? '' : `, via ${pick.originalTeamName}`}, from ${myTeamName}`}>
                {contents}
                <span className={styles.requestLabel}>Request</span>
            </button>
        ) : <div className={styles.row}>{contents}</div>}
    </MotionView>
})

export const RosterPlayerItem = memo(function RosterPlayerItem({
    item,
    slotType,
    togglingId,
    taxiingId,
    droppingId,
    avgFpts,
    avgMinutes,
    onClick,
    onLongPress,
    onToggleIR,
    allowIR = true,
    readOnly = false,
}: {
    item: RosterPlayer
    slotType: string
    togglingId: string | null
    taxiingId: string | null
    droppingId: string | null
    avgFpts?: number
    avgMinutes?: number | null
    onClick: (item: RosterPlayer) => void
    onLongPress: (item: RosterPlayer) => void
    onToggleIR: (item: RosterPlayer) => void
    allowIR?: boolean
    readOnly?: boolean
}) {
    const player = item.players
    const isBusy = togglingId === item.id || taxiingId === item.id || droppingId === item.id
    const onIr = rosterLocation(item) === 'ir'

    const locks = readAssetLocks(item)
    return (
        <div className={styles.wrap}><RosterPlayerRow item={item} avgFpts={avgFpts} avgMinutes={avgMinutes}
            leading={<><RosterSlotTag slotType={slotType} /><PendingMutationBadge rowId={player.id} /></>}
            onClick={() => onClick(item)} onLongPress={readOnly || locks.length ? undefined : () => onLongPress(item)} actions={<>
            {(onIr || allowIR && isIREligible(player.injury_status)) ? (
                <div className={styles.rowActions}>
                    <PressButton
                        className={styles.rosterActionTarget}
                        onClick={() => onToggleIR(item)}
                        disabled={isBusy || readOnly || locks.length > 0}
                        role="button"
                        aria-label={`${onIr ? 'Activate' : 'Move'} ${player.display_name}${onIr ? '' : ' to IR'}`}
                    >
                        <div className={cx(styles.rosterAction, onIr && styles.irButtonActive)}>
                            <span className={cx(styles.actionButtonText, onIr && styles.actionButtonTextActive)}>
                                {onIr ? 'Activate' : 'IR'}
                            </span>
                        </div>
                    </PressButton>
                </div>
            ) : null}
        </>} /></div>
    )
})

export const ReadOnlyRosterPlayerItem = memo(function ReadOnlyRosterPlayerItem({
    item,
    avgFpts,
    avgMinutes,
    onClick,
}: {
    item: RosterPlayer
    avgFpts?: number
    avgMinutes?: number | null
    onClick: () => void
}) {
    const player = item.players
    const locks = readAssetLocks(item)
    const open = <PressButton className={locks.length ? styles.rowMain : styles.row} onClick={onClick}
        role="button" aria-label={`Open ${player.display_name}`}>
        <PendingMutationBadge rowId={player.id} />
        <RosterPlayerContent item={item} avgFpts={avgFpts} avgMinutes={avgMinutes} />
        <span className={styles.chevron} aria-hidden>›</span>
    </PressButton>
    return locks.length ? <div className={styles.row}>{open}<LockedAssetNotice locks={locks} /></div> : open
})

export const TaxiPlayerItem = memo(function TaxiPlayerItem({
    item,
    taxiingId,
    avgFpts,
    avgMinutes,
    onClick,
    onToggleTaxi,
    readOnly = false,
}: {
    item: RosterPlayer
    taxiingId: string | null
    avgFpts?: number
    avgMinutes?: number | null
    onClick: (item: RosterPlayer) => void
    onToggleTaxi: (item: RosterPlayer) => void
    readOnly?: boolean
}) {
    const player = item.players

    const locks = readAssetLocks(item)
    const disabled = readOnly || taxiingId === item.id || locks.length > 0
    return (
        <div className={styles.wrap}><div className={styles.row}>
            <PressButton
                className={styles.rowMain}
                onClick={() => onClick(item)}
                role="button"
                aria-label={`Open ${player.display_name}`}
            >
                <RosterSlotTag slotType="TX" />
                <PendingMutationBadge rowId={player.id} />
                <RosterPlayerContent item={item} avgFpts={avgFpts} avgMinutes={avgMinutes} />
            </PressButton>
            <LockedAssetNotice locks={locks} />

            <PressButton
                className={styles.rosterActionTarget}
                onClick={() => onToggleTaxi(item)}
                disabled={disabled}
                role="button"
                aria-label={`Activate ${player.display_name}`}
                aria-disabled={disabled}
            >
                <div className={cx(styles.rosterAction, styles.taxiButtonActive)}>
                    <span className={cx(styles.actionButtonText, styles.actionButtonTextActive)}>Activate</span>
                </div>
            </PressButton>
        </div></div>
    )
})
