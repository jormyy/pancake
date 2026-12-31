import { TradeRemoveButton } from '@/components/trades/TradeRemoveButton'
import { useContext, useRef, useState } from 'react'
import { BeforeTradePlayer, ReturningPicker } from '@/hooks/use-trade-player-return'
import MaterialIcons from '@/components/ui/MaterialIcons'
import { useIsFocused } from '@/lib/navigation'
import { orderTradeAssets, tradeRosterAssetOrder } from '@/lib/trade-assets'
import { TradePlayerLink } from '@/components/trades/TradePlayerLink'
import { TradeAssetColumn } from '@/components/trades/TradeAssetColumn'
import { Card } from '@/components/ui/Card'
import { Input } from '@/components/ui/Input'
import { SectionBand } from '@/components/ui/SectionBand'
import { Sheet } from '@/components/ui/Sheet'
import { pickLabel, pickSpokenLabel } from '@/lib/picks'
import { pickSlotText } from '@/components/PickSlotText'
import { yearShort } from '@/lib/format'
import { playerSeasonContextText } from '@/lib/player-context'
import { TextField } from '@/components/ui/TextField'
import { colors, controlSize } from '@/constants/tokens'
import { cx } from '@/lib/cx'
import { canUpdateTradeFaabInput, MAX_TRADE_FAAB_DIGITS, validateTradeFaabInput } from '@/lib/multi-team-trade-state'
import type { TradeParticipantView } from '@/lib/trade-ui-model'
import styles from './ParticipantTradePanel.module.css'

const SEARCH_THRESHOLD = 8

type RouteTarget = { asset: 'player' | 'pick'; id: string; label: string }

type ParticipantTradePanelProps = {
    participant: TradeParticipantView
    myMemberId: string
    faabEnabled: boolean
    avgMap: Map<string, number>
    avgStatsMap: Map<string, { avg_minutes_played: number | null }>
    assetLabels?: ReadonlyMap<string, string>
    participantName: (memberId: string) => string
    onTogglePlayer: (memberId: string, playerId: string) => void
    onTogglePick: (memberId: string, pickId: string) => void
    onRemoveAsset?: (memberId: string, asset: 'player' | 'pick', assetId: string) => void
    blockedPlayerIds: ReadonlySet<string>
    blockedPickIds: ReadonlySet<string>
    onPlayerDestinationChange: (memberId: string, playerId: string, toMemberId: string) => void
    onPickDestinationChange: (memberId: string, pickId: string, toMemberId: string) => void
    onFaabChange: (memberId: string, toMemberId: string, value: string) => void
}

export function ParticipantTradePanel({
    participant,
    myMemberId,
    faabEnabled,
    avgMap,
    avgStatsMap,
    assetLabels,
    participantName,
    onTogglePlayer,
    onTogglePick,
    onRemoveAsset,
    blockedPlayerIds,
    blockedPickIds,
    onPlayerDestinationChange,
    onPickDestinationChange,
    onFaabChange,
}: ParticipantTradePanelProps) {
    const returning = useContext(ReturningPicker)
    const picker = returning?.memberId === participant.memberId ? returning : undefined
    const remember = useContext(BeforeTradePlayer)
    const scrollPosition = useRef(picker?.scrollTop ?? 0)
    const [adding, setAdding] = useState(Boolean(picker))
    const [query, setQuery] = useState(picker?.query ?? '')
    const [routing, setRouting] = useState<RouteTarget | null>(null)
    const focused = useIsFocused()
    const memberId = participant.memberId
    const mine = memberId === myMemberId
    const teamName = participantName(memberId)
    const showRoutes = participant.destinationIds.length > 1
    const remove = (asset: 'player' | 'pick', id: string) => {
        if (onRemoveAsset) onRemoveAsset(memberId, asset, id)
        else if (asset === 'player') onTogglePlayer(memberId, id)
        else onTogglePick(memberId, id)
    }
    const players = orderTradeAssets(participant.roster.filter((row) => participant.selectedPlayerIds.has(row.players.id)), tradeRosterAssetOrder)
    const missingPlayerIds = [...participant.selectedPlayerIds].filter((id) => !participant.roster.some((row) => row.players.id === id))
    const picks = orderTradeAssets(participant.picks.filter((pick) => participant.selectedPickIds.has(pick.pickId)))
    const missingPickIds = [...participant.selectedPickIds].filter((id) => !participant.picks.some((pick) => pick.pickId === id))
    const search = query.trim().toLowerCase()
    const roster = search
        ? participant.roster.filter((row) => row.players.display_name.toLowerCase().includes(search))
        : participant.roster
    const openAdding = () => setAdding(true)
    const closeAdding = () => { scrollPosition.current = 0; setAdding(false); setQuery('') }

    const routeChip = (target: RouteTarget, destinationId: string | undefined) => showRoutes ? (
        <button
            type="button"
            className={styles.routeChip}
            onClick={() => setRouting(target)}
            aria-label={`Choose who receives ${target.label}. Now to ${destinationId ? participantName(destinationId) : 'no team'}`}
            data-testid={`trade-route-${memberId}-${target.asset}-${target.id}`}
            id={`trade-route-${memberId}-${target.asset}-${target.id}`}
        >
            <div className={styles.routePill}>
                <span className={styles.routeText}>to {destinationId ? participantName(destinationId) : 'Choose team'}</span>
                <MaterialIcons name="expand-more" size={controlSize.icon.sm} color={colors.textSecondary} />
            </div>
        </button>
    ) : null

    const removeControl = (onClick: () => void, label: string, testId: string) => (
        <TradeRemoveButton label={label} data-testid={testId} onClick={onClick} />
    )
    const removeButton = (asset: 'player' | 'pick', id: string, label: string) =>
        removeControl(() => remove(asset, id), label, `trade-remove-${memberId}-${asset}-${id}`)
    const addLabel = faabEnabled ? 'Add players, picks or FAAB' : 'Add players or picks'

    const routeDestinationId = routing
        ? routing.asset === 'player' ? participant.playerDestinationIds[routing.id] : participant.pickDestinationIds[routing.id]
        : undefined

    return (
        <Card padding="none" elevated="none" style={{ overflow: 'hidden' }}>
            <SectionBand label={mine ? 'You send' : `${teamName} sends`} />
            {players.map((row) => {
                const player = row.players
                return (
                    <div key={`player:${player.id}`} className={styles.assetRow}>
                        <div className={styles.assetLine}>
                            <TradePlayerLink compact playerId={player.id} name={player.display_name} nbaId={player.nba_id} team={player.nba_team}
                                positions={player.eligible_positions ?? []} birthdate={player.birthdate} yearsExp={player.years_exp}
                                careerGames={player.career_regular_season_games} injuryStatus={player.injury_status}
                                stats={<span className={styles.statText}>{playerSeasonContextText({
                                    yearsExp: player.years_exp,
                                    avgFantasyPoints: avgMap.get(player.id) ?? null,
                                    avgMinutesPlayed: avgStatsMap.get(player.id)?.avg_minutes_played ?? null,
                                })}</span>} />
                            {removeButton('player', player.id, player.display_name)}
                        </div>
                        {routeChip({ asset: 'player', id: player.id, label: player.display_name }, participant.playerDestinationIds[player.id])}
                    </div>
                )
            })}
            {missingPlayerIds.map((id) => {
                const label = assetLabels?.get(`player:${id}`) ?? 'Player'
                return (
                    <div key={`missing-player:${id}`} className={styles.assetRow}>
                        <div className={styles.assetLine}>
                            <div className={styles.assetCopy}>
                                <span className={cx(styles.assetName, styles.oneLine)}>{label}</span>
                                <span className={styles.unavailable}>Unavailable from this team</span>
                            </div>
                            {removeButton('player', id, label)}
                        </div>
                    </div>
                )
            })}
            {picks.map((pick) => {
                const label = pickSpokenLabel(pick)
                return (
                    <div key={`pick:${pick.pickId}`} className={styles.assetRow}>
                        <div className={styles.assetLine}>
                            <div className={styles.pickCircle}>
                                <span className={styles.pickCircleText}>{yearShort(pick.seasonYear)}</span>
                            </div>
                            <div className={styles.assetCopy}>
                                <span className={cx(styles.assetName, styles.lines)} style={{ WebkitLineClamp: 2 }} aria-label={label}>{pickLabel(pick.seasonYear, pick.round)}{pickSlotText(pick)}</span>
                                <span className={styles.assetMeta}>via {pick.originalTeamName}</span>
                            </div>
                            {removeButton('pick', pick.pickId, `${label} pick via ${pick.originalTeamName}`)}
                        </div>
                        {routeChip({ asset: 'pick', id: pick.pickId, label: `${label} pick` }, participant.pickDestinationIds[pick.pickId])}
                    </div>
                )
            })}
            {missingPickIds.map((id) => {
                const pick = participant.unavailablePicks?.find((entry) => entry.pickId === id)
                const label = pick ? pickSpokenLabel(pick) : assetLabels?.get(`pick:${id}`) ?? 'Draft pick'
                return (
                    <div key={`missing-pick:${id}`} className={styles.assetRow}>
                        <div className={styles.assetLine}>
                            <div className={styles.assetCopy}>
                                {pick ? (
                                    <span className={cx(styles.assetName, styles.lines)} style={{ WebkitLineClamp: 2 }} aria-label={label}>{pickLabel(pick.seasonYear, pick.round)}{pickSlotText(pick)}</span>
                                ) : <span className={cx(styles.assetName, styles.oneLine)}>{label}</span>}
                                <span className={styles.unavailable}>Unavailable from this team</span>
                            </div>
                            {removeButton('pick', id, label)}
                        </div>
                    </div>
                )
            })}
            {faabEnabled ? participant.destinationIds.map((destinationId) => {
                const value = participant.faabInputs[destinationId] ?? ''
                const { amount, error } = validateTradeFaabInput(value)
                if (amount <= 0 && !error) return null
                const toName = participantName(destinationId)
                const amountLabel = `$${error ? value : amount} FAAB`
                return (
                    <div key={`faab:${destinationId}`} className={styles.assetRow}>
                        <div className={styles.assetLine}>
                            <button
                                type="button"
                                className={styles.faabSummary}
                                onClick={openAdding}
                                aria-label={`Edit ${amountLabel} sent by ${teamName} to ${toName}`}
                                data-testid={`trade-faab-edit-${memberId}-${destinationId}`}
                                id={`trade-faab-edit-${memberId}-${destinationId}`}
                            >
                                <div className={styles.faabCircle}>
                                    <span className={styles.pickCircleText}>$</span>
                                </div>
                                <div className={styles.assetCopy}>
                                    <span className={cx(styles.assetName, styles.oneLine)}>{amountLabel}</span>
                                    <span className={styles.assetMeta}>to {toName}</span>
                                </div>
                            </button>
                            {removeControl(() => onFaabChange(memberId, destinationId, ''), `${amountLabel} to ${toName}`,
                                `trade-remove-${memberId}-faab-${destinationId}`)}
                        </div>
                        {error ? (
                            <span className={styles.faabError} role="alert" aria-live="polite">
                                {error}
                            </span>
                        ) : null}
                    </div>
                )
            }) : null}
            <button
                type="button"
                className={styles.addRow}
                onClick={openAdding}
                aria-label={`${addLabel} from ${mine ? 'your team' : teamName}`}
                data-testid={`trade-add-assets-${memberId}`}
                id={`trade-add-assets-${memberId}`}
            >
                <MaterialIcons name="add" size={controlSize.icon.md} color={colors.primaryDark} />
                <span className={styles.addText}>{addLabel}</span>
            </button>

            <Sheet visible={adding} scrollPosition={scrollPosition} suspended={!focused} title={`${mine ? 'Your' : teamName} ${faabEnabled ? 'players, picks and FAAB' : 'players and picks'}`} onClose={closeAdding}>
                {adding ? (
                    <BeforeTradePlayer.Provider value={() => remember({ picker: { memberId, query, scrollTop: scrollPosition.current } })}>
                    <div className={styles.sheetBody}>
                        {participant.roster.length > SEARCH_THRESHOLD ? (
                            <Input value={query} onChange={setQuery} placeholder="Search players" leftIcon="search"
                                aria-label={`Search ${mine ? 'your' : teamName} players`} autoCorrect={false} />
                        ) : null}
                        <TradeAssetColumn
                            memberId={memberId}
                            roster={roster}
                            picks={search ? [] : participant.picks}
                            avgMap={avgMap}
                            avgStatsMap={avgStatsMap}
                            selectedPlayerIds={participant.selectedPlayerIds}
                            selectedPickIds={participant.selectedPickIds}
                            blockedPlayerIds={blockedPlayerIds}
                            blockedPickIds={blockedPickIds}
                            onTogglePlayer={(playerId) => onTogglePlayer(memberId, playerId)}
                            onTogglePick={(pickId) => onTogglePick(memberId, pickId)}
                            emptyText={search ? 'No matching players.' : 'No tradeable active players.'}
                            testIdPrefix={`trade-${memberId}`}
                        />
                        {faabEnabled && !search ? (
                            <div className={styles.faabSection}>
                                <span className={styles.faabHeading}>FAAB</span>
                                {participant.destinationIds.map((destinationId) => {
                                    const value = participant.faabInputs[destinationId] ?? ''
                                    const error = validateTradeFaabInput(value).error
                                    const toName = participantName(destinationId)
                                    return (
                                        <div key={`faab:${destinationId}`} className={styles.faabField}>
                                            <div className={styles.assetLine}>
                                                <span className={styles.faabLabel}>To {toName}</span>
                                                <TextField
                                                    className={cx(styles.faabInput, error && styles.faabInputInvalid)}
                                                    value={value}
                                                    placeholder="0"
                                                    placeholderColor={colors.inputPlaceholder}
                                                    onChange={(nextValue) => {
                                                        if (canUpdateTradeFaabInput(value, nextValue)) onFaabChange(memberId, destinationId, nextValue)
                                                    }}
                                                    maxLength={Math.max(MAX_TRADE_FAAB_DIGITS, value.length)}
                                                    inputMode="numeric"
                                                    aria-label={error
                                                        ? `FAAB sent by ${teamName} to ${toName}. ${error}`
                                                        : `FAAB sent by ${teamName} to ${toName}`}
                                                    aria-invalid={Boolean(error)}
                                                    data-testid={`trade-faab-${memberId}-${destinationId}`}
                                                    id={`trade-faab-${memberId}-${destinationId}`}
                                                />
                                            </div>
                                            {error ? (
                                                <span className={styles.faabError} role="alert" aria-live="polite"
                                                    data-testid={`trade-faab-error-${memberId}-${destinationId}`}>
                                                    {error}
                                                </span>
                                            ) : null}
                                        </div>
                                    )
                                })}
                            </div>
                        ) : null}
                    </div>
                    </BeforeTradePlayer.Provider>
                ) : null}
            </Sheet>

            <Sheet visible={routing !== null} title={routing ? `Send ${routing.label} to` : undefined} onClose={() => setRouting(null)}>
                {routing ? participant.destinationIds.map((destinationId) => {
                    const active = destinationId === routeDestinationId
                    const testId = `trade-${routing.asset}-route-${memberId}-${routing.id}-${destinationId}`
                    return (
                        <button
                            type="button"
                            key={destinationId}
                            className={styles.sheetOption}
                            onClick={() => {
                                if (routing.asset === 'player') onPlayerDestinationChange(memberId, routing.id, destinationId)
                                else onPickDestinationChange(memberId, routing.id, destinationId)
                                setRouting(null)
                            }}
                            aria-label={`Route ${routing.label} to ${participantName(destinationId)}`}
                            aria-selected={active}
                            data-testid={testId}
                            id={testId}
                        >
                            <span className={cx(styles.sheetOptionText, active && styles.sheetOptionTextActive)}>
                                {participantName(destinationId)}
                            </span>
                            {active ? <MaterialIcons name="check" size={controlSize.icon.md} color={colors.primaryDark} /> : null}
                        </button>
                    )
                }) : null}
            </Sheet>
        </Card>
    )
}
