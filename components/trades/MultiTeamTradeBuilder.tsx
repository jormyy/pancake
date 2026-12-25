import { useLeagueTimezone } from '@/hooks/use-league-timezone'
import { formatLeagueDateTime } from '@/lib/timezone'
import { playerSeasonContextText } from '@/lib/player-context'
import { pickSpokenLabel } from '@/lib/picks'
import type { TradePickContext } from '@/lib/trade-pick-label'
import { DeferredContent } from '@/components/ui/DeferredContent'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useWindowDimensions } from '@/lib/window-dimensions'
import { MAX_TRADE_EXPIRATION_DAYS, MAX_TRADE_NOTES_BYTES, utf8ByteLength } from '@pancake/core'
import { MultiTeamTradeOverview, type TradeFlowItem } from '@/components/trades/MultiTeamTradeOverview'
import { Card } from '@/components/ui/Card'
import { SectionBand } from '@/components/ui/SectionBand'
import { ParticipantTradePanel } from '@/components/trades/ParticipantTradePanel'
import { TextField } from '@/components/ui/TextField'
import { breakpoints, colors, layout, spacing } from '@/constants/tokens'
import { cx } from '@/lib/cx'
import type { TradeParticipantView } from '@/lib/trade-ui-model'
import { buildTradeComposerPayload } from '@/lib/trade-composer'
import type { LeagueStatus } from '@/types/database'
import type { MultiTeamTradeItemPayload } from '@/lib/trades'
import styles from './MultiTeamTradeBuilder.module.css'

type MultiTeamTradeBuilderProps = {
    participants: TradeParticipantView[]
    items: MultiTeamTradeItemPayload[]
    myMemberId: string
    faabEnabled: boolean
    notes?: string
    notesError: string | null
    expirationDays?: string
    leagueStatus?: LeagueStatus | null
    tradeDeadline?: string | null
    showTerms?: boolean
    expirationError: string | null
    rosterError: string | null
    rosterLoading: boolean
    avgMap: Map<string, number>
    avgStatsMap: Map<string, { avg_minutes_played: number | null }>
    assetLabels?: ReadonlyMap<string, string>
    participantName: (memberId: string) => string
    onRetry: () => void
    onTogglePlayer: (memberId: string, playerId: string) => void
    onTogglePick: (memberId: string, pickId: string) => void
    onRemoveAsset: (memberId: string, asset: 'player' | 'pick', assetId: string) => void
    onPlayerDestinationChange: (memberId: string, playerId: string, toMemberId: string) => void
    onPickDestinationChange: (memberId: string, pickId: string, toMemberId: string) => void
    onFaabChange: (memberId: string, toMemberId: string, value: string) => void
    onNotesChange?: (value: string) => void
    onExpirationDaysChange?: (value: string) => void
    reviewOnly?: boolean
}

export function MultiTeamTradeBuilder({
    participants,
    items,
    myMemberId,
    faabEnabled,
    notes = '',
    notesError,
    expirationDays = '',
    leagueStatus,
    tradeDeadline,
    showTerms = true,
    expirationError,
    rosterError,
    rosterLoading,
    avgMap,
    avgStatsMap,
    assetLabels,
    participantName,
    onRetry,
    onTogglePlayer,
    onTogglePick,
    onRemoveAsset,
    onPlayerDestinationChange,
    onPickDestinationChange,
    onFaabChange,
    onNotesChange,
    onExpirationDaysChange,
    reviewOnly = false,
}: MultiTeamTradeBuilderProps) {
    const timezone = useLeagueTimezone()
    const { width } = useWindowDimensions()
    const [contentWidth, setContentWidth] = useState(Math.min(width, 900))
    const reviewRoot = useRef<HTMLDivElement>(null)
    // The review's width decides its column layout, as its onLayout did.
    useLayoutEffect(() => {
        const node = reviewRoot.current
        if (!node) return
        setContentWidth(node.getBoundingClientRect().width)
        if (typeof ResizeObserver === 'undefined') return
        const observer = new ResizeObserver(() => setContentWidth(node.getBoundingClientRect().width))
        observer.observe(node)
        return () => observer.disconnect()
    }, [reviewOnly, rosterLoading])
    const shellContentWidth = width >= breakpoints.compact ? width - layout.sidebarWidth : width
    const useColumns = Math.min(contentWidth, shellContentWidth) >= 880
    const notesBytes = utf8ByteLength(notes)
    const expiresAt = reviewOnly && showTerms ? buildTradeComposerPayload({
        offerPlayerIds: [], requestPlayerIds: [], offerPickIds: [], requestPickIds: [],
        notes, offerFaabInput: '0', requestFaabInput: '0', expirationDaysInput: expirationDays,
        leagueStatus, tradeDeadline,
    }).payload.expiresAt : null

    const overviewItems = useMemo<TradeFlowItem[]>(() => items.map((item) => {
        const player = item.kind === 'player'
            ? participants.flatMap((entry) => entry.roster).find((entry) => entry.players.id === item.playerId)
            : null
        const pick = item.kind === 'pick'
            ? participants.flatMap((entry) => [...entry.picks, ...entry.unavailablePicks ?? []]).find((entry) => entry.pickId === item.pickId)
            : null
        const assetKey = item.kind === 'player' ? `player:${item.playerId}`
            : item.kind === 'pick' ? `pick:${item.pickId}` : 'faab'
        const label = item.kind === 'player'
            ? player?.players.display_name ?? assetLabels?.get(assetKey) ?? 'Player'
            : item.kind === 'pick'
                ? pick ? pickSpokenLabel(pick) : assetLabels?.get(assetKey) ?? 'Draft pick'
                : `$${item.faabAmount} FAAB`
        const sender = participants.find((participant) => participant.memberId === item.fromMemberId)
        const available = item.kind === 'player'
            ? sender?.roster.some((entry) => entry.players.id === item.playerId)
            : item.kind === 'pick' ? sender?.picks.some((entry) => entry.pickId === item.pickId) : true
        return {
            key: `${assetKey}:${item.fromMemberId}:${item.toMemberId}`,
            fromMemberId: item.fromMemberId,
            toMemberId: item.toMemberId,
            label,
            tradeValue: player?.tradeValue,
            playerId: item.kind === 'player' ? item.playerId : undefined,
            pick: item.kind === 'pick' && pick ? { ...pick, fromMemberId: item.fromMemberId, toMemberId: item.toMemberId } : undefined,
            player: item.kind === 'player' ? {
                playerId: item.playerId, name: label, nbaId: player?.players.nba_id, team: player?.players.nba_team,
                positions: player?.players.eligible_positions ?? (player?.players.position ? [player.players.position] : []),
                birthdate: player?.players.birthdate, yearsExp: player?.players.years_exp, careerGames: player?.players.career_regular_season_games, injuryStatus: player?.players.injury_status,
                stats: playerSeasonContextText({ avgFantasyPoints: avgMap.get(item.playerId), avgMinutesPlayed: avgStatsMap.get(item.playerId)?.avg_minutes_played }),
            } : undefined,
            detail: available ? null : 'Unavailable from this team',
        }
    }), [assetLabels, items, participants, avgMap, avgStatsMap])
    const pickContext: TradePickContext = { viewerMemberId: myMemberId, memberNames: Object.fromEntries(participants.map(participant => [participant.memberId, participantName(participant.memberId)])) }

    if (rosterError) {
        return (
            <button
                type="button"
                className={styles.rosterErrorRow}
                onClick={onRetry}
                aria-label="Failed to load rosters. Tap to retry."
            >
                <span className={styles.rosterErrorText}>Failed to load rosters. Tap to retry.</span>
            </button>
        )
    }

    const panels = participants.map((participant) => (
        <ParticipantTradePanel
            key={participant.memberId}
            participant={participant}
            myMemberId={myMemberId}
            faabEnabled={faabEnabled}
            avgMap={avgMap}
            avgStatsMap={avgStatsMap}
            assetLabels={assetLabels}
            participantName={participantName}
            onTogglePlayer={onTogglePlayer}
            onTogglePick={onTogglePick}
            onRemoveAsset={onRemoveAsset}
            blockedPlayerIds={new Set(participants.filter((entry) => entry.memberId !== participant.memberId)
                .flatMap((entry) => [...entry.selectedPlayerIds]))}
            blockedPickIds={new Set(participants.filter((entry) => entry.memberId !== participant.memberId)
                .flatMap((entry) => [...entry.selectedPickIds]))}
            onPlayerDestinationChange={onPlayerDestinationChange}
            onPickDestinationChange={onPickDestinationChange}
            onFaabChange={onFaabChange}
        />
    ))

    const overviewParticipants = participants.map((participant) => ({
        memberId: participant.memberId,
        label: participant.memberId === myMemberId ? 'You' : participantName(participant.memberId),
    }))

    if (reviewOnly) {
        return (
            <DeferredContent ready={!rosterLoading}>
            <div ref={reviewRoot} className={styles.reviewRoot}>
                <div className={styles.reviewHeading}>
                    <span className={styles.reviewTitle}>
                        {participants.length}-team trade · {items.length} {items.length === 1 ? 'asset' : 'assets'}
                    </span>
                </div>
                <MultiTeamTradeOverview pickContext={pickContext}
                    participants={overviewParticipants}
                    items={overviewItems}
                    columns={useColumns}
                    style={{ marginHorizontal: spacing.lg }}
                />
                {showTerms ? <div className={styles.reviewTerms}>
                    <span className={styles.reviewTermsValue}>
                        {expiresAt ? `Expires ${formatLeagueDateTime(expiresAt, timezone)}` : 'No expiry'}
                    </span>
                    {notes.trim() ? <>
                        <span className={styles.reviewTermsLabel}>NOTE</span>
                        <span className={styles.reviewTermsValue}>{notes.trim()}</span>
                    </> : null}
                </div> : null}
            </div>
            </DeferredContent>
        )
    }

    return (
        <DeferredContent ready={!rosterLoading}>
        <div className={styles.root}>
            {overviewItems.some((item) => item.detail) ? (
                <span className={styles.routeWarning} role="alert">
                    Remove unavailable players or picks before you review this trade.
                </span>
            ) : null}
            {panels}
            {showTerms ? <Card padding="none" elevated="none" style={{ overflow: 'hidden' }}>
                <SectionBand label="Offer terms" />
                <div className={styles.termsBody}>
                    <TextField
                        className={cx(styles.notesInput, notesError && styles.notesInputInvalid)}
                        placeholder="Add a message to your trade offer..."
                        placeholderTextColor={colors.inputPlaceholder}
                        value={notes}
                        onChangeText={(value) => {
                            const nextBytes = utf8ByteLength(value)
                            if (nextBytes <= MAX_TRADE_NOTES_BYTES || nextBytes < notesBytes) onNotesChange?.(value)
                        }}
                        multiline
                        numberOfLines={3}
                        accessibilityLabel={notesError
                            ? `Trade notes. ${notesError}`
                            : `Trade notes. ${notesBytes} of ${MAX_TRADE_NOTES_BYTES} UTF-8 bytes.`
                        }
                        aria-invalid={Boolean(notesError)}
                        testID="trade-notes-input"
                    />
                    <div className={styles.notesMeta}>
                        {notesError ? (
                            <span
                                className={styles.notesError}
                                role="alert"
                                aria-live="polite"
                                data-testid="trade-notes-error"
                            >
                                {notesError}
                            </span>
                        ) : null}
                        <span
                            className={cx(styles.notesCount, notesError && styles.notesCountInvalid)}
                            aria-label={`Trade notes byte count: ${notesBytes} of ${MAX_TRADE_NOTES_BYTES}`}
                            data-testid="trade-notes-count"
                        >
                            {notesBytes} / {MAX_TRADE_NOTES_BYTES} bytes
                        </span>
                    </div>
                    <div className={styles.termField}>
                        <span className={styles.termLabel}>Expires in days</span>
                        <TextField
                            className={cx(styles.termInput, expirationError && styles.termInputInvalid)}
                            value={expirationDays}
                            onChangeText={(value) => {
                                if (/^\d*$/.test(value) && value.length <= String(MAX_TRADE_EXPIRATION_DAYS).length) {
                                    onExpirationDaysChange?.(value)
                                }
                            }}
                            maxLength={String(MAX_TRADE_EXPIRATION_DAYS).length}
                            keyboardType="numeric"
                            accessibilityLabel={expirationError
                                ? `Trade offer expiration in days. ${expirationError}`
                                : 'Trade offer expiration in days'
                            }
                            aria-invalid={Boolean(expirationError)}
                        />
                    </div>
                    {expirationError ? (
                        <span
                            className={styles.termError}
                            role="alert"
                            aria-live="polite"
                            data-testid="trade-expiration-error"
                        >
                            {expirationError}
                        </span>
                    ) : null}
                </div>
            </Card> : null}
        </div>
        </DeferredContent>
    )
}
