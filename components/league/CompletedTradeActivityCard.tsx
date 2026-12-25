import { AssetList, tradeFlowItem } from '@/components/trades/TradeCard'
import { MultiTeamTradeOverview, type TradeFlowItem } from '@/components/trades/MultiTeamTradeOverview'
import { useLeagueTimezone } from '@/hooks/use-league-timezone'
import { formatLeagueDateTime } from '@/lib/timezone'
import type { TransactionRow } from '@/lib/transactions'
import type { TradeItem } from '@/lib/trades'
import styles from './CompletedTradeActivityCard.module.css'

export function CompletedTradeActivityCard({ item, myMemberId, padX }: { item: TransactionRow; myMemberId?: string; padX: number }) {
    const timezone = useLeagueTimezone()
    const routed = [...item.tradePlayers ?? [], ...item.tradePicks ?? [], ...item.tradeFaab ?? []]
    const assets: TradeItem[] = routed.map(asset => asset.kind === 'player'
        ? { ...asset, position: asset.position ?? null, nbaTeam: asset.nbaTeam ?? null }
        : asset)
    const names = new Map<string, string>()
    if (item.memberId) names.set(item.memberId, item.teamName)
    if (item.targetMemberId && item.targetTeamName) names.set(item.targetMemberId, item.targetTeamName)
    for (const asset of routed) {
        if (asset.fromMemberId) names.set(asset.fromMemberId, asset.fromTeamName)
        if (asset.toMemberId) names.set(asset.toMemberId, asset.toTeamName)
    }
    for (const [index, name] of (item.participantTeamNames ?? []).entries()) {
        if (![...names.values()].includes(name)) names.set(`participant-${index}`, name)
    }
    const participants = [...names].map(([memberId, label]) => ({ memberId, label }))
    const pickContext = { viewerMemberId: myMemberId ?? '', memberNames: Object.fromEntries(names) }
    return (
        <div className={styles.frame} style={{ paddingInline: padX }}>
            <div data-testid={`trade-activity-${item.id}`} className={styles.card}>
                <div className={styles.header}>
                    <span className={styles.title}>Trade completed</span>
                    <span className={styles.time}>{formatLeagueDateTime(item.occurredAt, timezone)}</span>
                </div>
                {assets.length === 0 ? (
                    <div className={styles.fallbackBox}>
                        <span className={styles.title}>{participants.map(team => team.label).join(' · ')}</span>
                        <span className={styles.fallback}>{item.body ?? 'Trade asset details are unavailable.'}</span>
                    </div>
                ) : participants.length > 2 ? (
                    <MultiTeamTradeOverview compact participants={participants} pickContext={pickContext} showPickDirection={false}
                        items={assets.map(tradeFlowItem).filter((asset): asset is TradeFlowItem => asset !== null)} />
                ) : participants.map(team => (
                    <AssetList key={team.memberId} label={`${team.label} receives`} stacked showContext={false}
                        items={assets.filter(asset => asset.toMemberId === team.memberId)} pickContext={pickContext} />
                ))}
            </div>
        </div>
    )
}
