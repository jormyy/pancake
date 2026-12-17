import { Fragment, useMemo, useState } from 'react'
import { StyleSheet, Text, View } from 'react-native'
import { EmptyState } from '@/components/EmptyState'
import { Card } from '@/components/ui/Card'
import { ListHeader } from '@/components/ui/ListHeader'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { colors, spacing, textStyles } from '@/constants/tokens'
import { formatLeagueDate } from '@/lib/timezone'
import { historyAssetPick, type CompletedTradeHistory, type HistoryTradeAsset, type ManagerTradeCount, type TradeSeason } from '@/lib/league-history'
import { tradePickLabelParts, tradePickSpokenLabel } from '@/lib/trade-pick-label'
import { pickSlotText } from '@/components/PickSlotText'

function seasonLabel(year: number) {
    return `${year - 1}–${String(year).slice(-2)}`
}

function TradeHistoryHeading({ description }: { description: string }) {
    return (
        <View style={styles.copy}>
            <Text role="heading" accessibilityRole="header" style={textStyles.pageTitle}>Trade history</Text>
            <Text style={textStyles.meta}>{description}</Text>
        </View>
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
                <View style={styles.copy}>
                    <Text style={textStyles.sectionLabel}>Season</Text>
                    <SegmentedControl options={orderedSeasons.map(row => ({
                        value: row.id,
                        label: seasonLabel(row.year),
                        accessibilityLabel: row.isCurrent ? `${seasonLabel(row.year)}, in progress` : seasonLabel(row.year),
                    }))} value={seasonId} onChange={setSelectedSeasonId} accessibilityLabel="Trade season" idBase="trade-season" scrollable />
                </View>
            ) : null}
            <Text role="heading" accessibilityRole="header" style={textStyles.rowTitle}>Trades by manager</Text>
            {displayedCounts.length ? (
                <Card padding="none" elevated="none" style={styles.table}>
                    <ListHeader style={styles.row}>
                        <Text style={[textStyles.tableHeader, styles.team]}>Manager</Text>
                        {season ? (
                            <View style={styles.seasonColumn}>
                                <Text style={[textStyles.tableHeader, styles.count]}>{seasonLabel(season.year)}</Text>
                                {season.isCurrent ? <Text style={[textStyles.meta, styles.count]}>In progress</Text> : null}
                            </View>
                        ) : null}
                        <Text style={[textStyles.tableHeader, styles.count]}>All seasons</Text>
                    </ListHeader>
                    <View role="list" aria-label="Trades by manager">
                        {displayedCounts.map(entry => {
                            const inSeason = season ? seasonCount(entry) : 0
                            return (
                                <View key={entry.memberId} role="listitem" style={styles.managerRow}
                                    accessibilityLabel={season
                                        ? `${entry.teamName}, ${inSeason} ${inSeason === 1 ? 'trade' : 'trades'} in ${seasonLabel(season.year)}, ${entry.count} ${entry.count === 1 ? 'trade' : 'trades'} all seasons`
                                        : `${entry.teamName}, ${entry.count} ${entry.count === 1 ? 'trade' : 'trades'} all seasons`}>
                                    <Text style={[textStyles.rowTitle, styles.team]} numberOfLines={1}>{entry.teamName}</Text>
                                    {season ? <Text style={[textStyles.tableCell, styles.count]} numberOfLines={1}>{inSeason}</Text> : null}
                                    <Text style={[textStyles.tableCell, styles.count]} numberOfLines={1}>{entry.count}</Text>
                                </View>
                            )
                        })}
                    </View>
                </Card>
            ) : (
                <EmptyState fullScreen={false} message="No managers yet." description="League managers appear here once they join." />
            )}
            <Text style={textStyles.meta}>All seasons means every season played in Pancake.</Text>
            {unattributed ? (
                <Text style={textStyles.meta}>{`${unattributed} completed ${unattributed === 1 ? 'trade has' : 'trades have'} no manager record and ${unattributed === 1 ? 'is' : 'are'} not counted above.`}</Text>
            ) : null}
            {season ? null : <Text style={textStyles.meta}>Season detail appears after History refreshes.</Text>}
            <Text role="heading" accessibilityRole="header" style={textStyles.rowTitle}>{season ? `Trades in ${seasonLabel(season.year)}` : 'Completed trades'}</Text>
            {displayedTrades.length ? (
                <View role="list" aria-label="Completed trades" style={styles.trades}>
                    {displayedTrades.map(trade => {
                        const label = `Trade completed ${formatLeagueDate(trade.completedAt)}: ${trade.participants.map(participant => participant.teamName).join(', ')}`
                        return (
                            <View key={trade.id} role="listitem" aria-label={label} accessibilityLabel={label}>
                                <Card elevated="none" style={styles.trade}>
                                    <View style={styles.tradeHeader}>
                                        <Text style={textStyles.sectionLabel}>Trade completed</Text>
                                        <Text style={textStyles.meta}>{formatLeagueDate(trade.completedAt)}</Text>
                                    </View>
                                    <View style={styles.participants}>
                                        {trade.participants.map(participant => (
                                            <View key={participant.memberId} style={styles.participant}>
                                                <Text style={textStyles.rowTitle} numberOfLines={1}>{participant.teamName}</Text>
                                                <ReceivedAssets assets={participant.received} />
                                            </View>
                                        ))}
                                    </View>
                                </Card>
                            </View>
                        )
                    })}
                </View>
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
        <Text style={textStyles.meta} accessibilityLabel={`Received ${assets.length ? spoken.join(' · ') : 'no assets'}`}>
            {'Received '}
            {assets.length ? assets.map((asset, index) => <Fragment key={index}>{index ? ' · ' : ''}{receivedAsset(asset)}</Fragment>) : 'no assets'}
        </Text>
    )
}

const styles = StyleSheet.create({
    copy: { gap: spacing.xs },
    table: { overflow: 'hidden' },
    row: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: spacing.sm, gap: spacing.xs },
    managerRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: spacing.sm, paddingVertical: spacing.md, gap: spacing.xs, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.borderLight },
    team: { flex: 1, minWidth: 0 },
    seasonColumn: { width: 76, alignItems: 'flex-end', flexShrink: 0 },
    count: { width: 76, textAlign: 'right', flexShrink: 0 },
    trades: { gap: spacing.md },
    trade: { gap: spacing.sm },
    tradeHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm, flexWrap: 'wrap' },
    participants: { gap: spacing.sm },
    participant: { gap: spacing.xxs },
})
