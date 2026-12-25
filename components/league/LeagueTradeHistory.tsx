import { Fragment, useMemo, useState } from 'react'
import { EmptyState } from '@/components/EmptyState'
import { Card } from '@/components/ui/Card'
import { ListHeader } from '@/components/ui/ListHeader'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { spacing } from '@/constants/tokens'
import { cx } from '@/lib/cx'
import { formatLeagueDate } from '@/lib/timezone'
import { historyAssetPick, type CompletedTradeHistory, type HistoryTradeAsset, type ManagerTradeCount, type TradeSeason } from '@/lib/league-history'
import { tradePickLabelParts, tradePickSpokenLabel } from '@/lib/trade-pick-label'
import { pickSlotText } from '@/components/PickSlotText'
import styles from './LeagueTradeHistory.module.css'

/** React Native styles for the converted Card and ListHeader, which still take them. */
const TABLE = { overflow: 'hidden' } as const
const HEADER_ROW = { flexDirection: 'row', alignItems: 'center', paddingHorizontal: spacing.sm, gap: spacing.xs } as const
const TRADE = { gap: spacing.sm }

function seasonLabel(year: number) {
    return `${year - 1}–${String(year).slice(-2)}`
}

function TradeHistoryHeading({ description }: { description: string }) {
    return (
        <div className={styles.copy}>
            <span role="heading" aria-level={1} className={styles.pageTitle}>Trade history</span>
            <span className={styles.meta}>{description}</span>
        </div>
    )
}

export function LeagueTradeHistory({ trades, tradeCounts, tradeSeasons }: {
    trades?: CompletedTradeHistory[]
    tradeCounts?: ManagerTradeCount[]
    tradeSeasons?: TradeSeason[]
}) {
    const [selectedSeasonId, setSelectedSeasonId] = useState<string | null>(null)
    const orderedSeasons = useMemo(() => [...(tradeSeasons ?? [])].sort((a, b) => b.year - a.year || a.id.localeCompare(b.id)), [tradeSeasons])
    const currentSeason = orderedSeasons.find(season => season.isCurrent) ?? orderedSeasons[0]
    const selectedSeason = orderedSeasons.find(season => season.id === selectedSeasonId) ?? currentSeason
    const season = tradeSeasons ? selectedSeason : undefined
    const seasonId = season?.id ?? ''
    const seasonCount = (entry: ManagerTradeCount) => entry.seasonCounts?.[seasonId] ?? 0
    const orderedCounts = useMemo(() => [...(tradeCounts ?? [])].sort((a, b) => (b.seasonCounts?.[seasonId] ?? 0) - (a.seasonCounts?.[seasonId] ?? 0) || b.count - a.count || a.teamName.localeCompare(b.teamName, undefined, { numeric: true }) || a.memberId.localeCompare(b.memberId)), [tradeCounts, seasonId])
    const orderedTrades = useMemo(() => [...(trades ?? [])].filter(trade => trade.seasonId === seasonId).sort((a, b) => Date.parse(b.completedAt) - Date.parse(a.completedAt) || b.id.localeCompare(a.id)), [trades, seasonId])
    const allTrades = useMemo(() => [...(trades ?? [])].sort((a, b) => Date.parse(b.completedAt) - Date.parse(a.completedAt) || b.id.localeCompare(a.id)), [trades])
    const allSeasonCounts = useMemo(() => [...(tradeCounts ?? [])].sort((a, b) => b.count - a.count || a.teamName.localeCompare(b.teamName, undefined, { numeric: true }) || a.memberId.localeCompare(b.memberId)), [tradeCounts])
    const unattributed = season ? orderedSeasons.reduce((total, row) => total + row.withoutManagers, 0) : 0
    const displayedCounts = season ? orderedCounts : allSeasonCounts
    const displayedTrades = season ? orderedTrades : allTrades

    if (!trades || !tradeCounts) {
        return (
            <>
                <TradeHistoryHeading description="Completed trades for each manager, by season." />
                <EmptyState fullScreen={false} message="Trade history is unavailable." description="This server does not return trade history yet." />
            </>
        )
    }

    if (tradeSeasons && !season) {
        return (
            <>
                <TradeHistoryHeading description="Completed trades for each manager, by season." />
                <EmptyState fullScreen={false} message="No seasons yet." description="Trade history starts with your league's first Pancake season." />
            </>
        )
    }

    return (
        <>
            <TradeHistoryHeading description={season ? 'Completed trades for each manager, by season.' : 'Completed trades for each manager across all Pancake seasons.'} />
            {season ? (
                <div className={styles.copy}>
                    <span className={styles.sectionLabel}>Season</span>
                    <SegmentedControl options={orderedSeasons.map(row => ({
                        value: row.id,
                        label: seasonLabel(row.year),
                        accessibilityLabel: row.isCurrent ? `${seasonLabel(row.year)}, in progress` : seasonLabel(row.year),
                    }))} value={seasonId} onChange={setSelectedSeasonId} accessibilityLabel="Trade season" idBase="trade-season" scrollable />
                </div>
            ) : null}
            <span role="heading" aria-level={1} className={styles.rowTitle}>Trades by manager</span>
            {displayedCounts.length ? (
                <Card padding="none" elevated="none" style={TABLE}>
                    <ListHeader style={HEADER_ROW}>
                        <span className={styles.teamHeader}>Manager</span>
                        {season ? (
                            <div className={styles.seasonColumn}>
                                <span className={styles.countHeader}>{seasonLabel(season.year)}</span>
                                {season.isCurrent ? <span className={styles.countMeta}>In progress</span> : null}
                            </div>
                        ) : null}
                        <span className={styles.countHeader}>All seasons</span>
                    </ListHeader>
                    <div className={styles.list} role="list" aria-label="Trades by manager">
                        {displayedCounts.map(entry => {
                            const inSeason = season ? seasonCount(entry) : 0
                            return (
                                <div key={entry.memberId} role="listitem" className={styles.managerRow}
                                    aria-label={season
                                        ? `${entry.teamName}, ${inSeason} ${inSeason === 1 ? 'trade' : 'trades'} in ${seasonLabel(season.year)}, ${entry.count} ${entry.count === 1 ? 'trade' : 'trades'} all seasons`
                                        : `${entry.teamName}, ${entry.count} ${entry.count === 1 ? 'trade' : 'trades'} all seasons`}>
                                    <span className={styles.team}>{entry.teamName}</span>
                                    {season ? <span className={styles.countCell}>{inSeason}</span> : null}
                                    <span className={styles.countCell}>{entry.count}</span>
                                </div>
                            )
                        })}
                    </div>
                </Card>
            ) : (
                <EmptyState fullScreen={false} message="No managers yet." description="League managers appear here once they join." />
            )}
            <span className={styles.meta}>All seasons means every season played in Pancake.</span>
            {unattributed ? (
                <span className={styles.meta}>{`${unattributed} completed ${unattributed === 1 ? 'trade has' : 'trades have'} no manager record and ${unattributed === 1 ? 'is' : 'are'} not counted above.`}</span>
            ) : null}
            {season ? null : <span className={styles.meta}>Season detail appears after History refreshes.</span>}
            <span role="heading" aria-level={1} className={styles.rowTitle}>{season ? `Trades in ${seasonLabel(season.year)}` : 'Completed trades'}</span>
            {displayedTrades.length ? (
                <div role="list" aria-label="Completed trades" className={styles.trades}>
                    {displayedTrades.map(trade => {
                        const label = `Trade completed ${formatLeagueDate(trade.completedAt)}: ${trade.participants.map(participant => participant.teamName).join(', ')}`
                        return (
                            <div key={trade.id} role="listitem" aria-label={label} className={styles.list}>
                                <Card elevated="none" style={TRADE}>
                                    <div className={styles.tradeHeader}>
                                        <span className={styles.sectionLabel}>Trade completed</span>
                                        <span className={styles.meta}>{formatLeagueDate(trade.completedAt)}</span>
                                    </div>
                                    <div className={styles.participants}>
                                        {trade.participants.map(participant => (
                                            <div key={participant.memberId} className={styles.participant}>
                                                <span className={cx(styles.rowTitle, styles.oneLine)}>{participant.teamName}</span>
                                                <ReceivedAssets assets={participant.received} />
                                            </div>
                                        ))}
                                    </div>
                                </Card>
                            </div>
                        )
                    })}
                </div>
            ) : (
                <EmptyState fullScreen={false} message={season ? `No completed trades in ${seasonLabel(season.year)}.` : 'No completed trades yet.'} description={season ? 'Completed trades from this season appear here.' : 'Completed trades appear here after they are accepted.'} />
            )}
        </>
    )
}

function receivedAsset(asset: HistoryTradeAsset) {
    const pick = historyAssetPick(asset)
    if (!pick) return asset.label
    const { name, rest } = tradePickLabelParts(pick, undefined, false)
    return <>{name}{pickSlotText(pick)}{rest}</>
}

// A screen reader would read the muted slot as "proj. 1.04", so the line's label speaks each slot in full.
function ReceivedAssets({ assets }: { assets: HistoryTradeAsset[] }) {
    const spoken = assets.map(asset => { const pick = historyAssetPick(asset); return pick ? tradePickSpokenLabel(pick, undefined, false) : asset.label })
    return (
        <span className={styles.meta} aria-label={`Received ${assets.length ? spoken.join(' · ') : 'no assets'}`}>
            {'Received '}
            {assets.length ? assets.map((asset, index) => <Fragment key={index}>{index ? ' · ' : ''}{receivedAsset(asset)}</Fragment>) : 'no assets'}
        </span>
    )
}
