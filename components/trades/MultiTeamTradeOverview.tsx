import { orderTradeAssets } from '@/lib/trade-assets'
import { TradePlayerLink, type TradePlayerLinkProps } from '@/components/trades/TradePlayerLink'
import { TradePickLabel } from '@/components/trades/TradePickLabel'
import { SectionBand } from '@/components/ui/SectionBand'
import { tradePickSpokenLabel, type TradePickContext } from '@/lib/trade-pick-label'
import type { TradePickItem } from '@/lib/trades'
import MaterialIcons from '@/components/ui/MaterialIcons'
import { useMemo } from 'react'
import { colors } from '@/constants/tokens'
import { cx } from '@/lib/cx'
import { domStyle } from '@/lib/dom-style'
import styles from './MultiTeamTradeOverview.module.css'

type TradeFlowParticipant = {
    memberId: string
    label: string
    statusLabel?: string | null
    statusComplete?: boolean
}

export type TradeFlowItem = {
    key: string
    fromMemberId: string
    toMemberId: string
    label: string
    tradeValue?: number | null
    playerId?: string
    detail?: string | null
    player?: TradePlayerLinkProps
    pick?: TradePickItem
}

type MultiTeamTradeOverviewProps = {
    participants: TradeFlowParticipant[]
    items: TradeFlowItem[]
    compact?: boolean
    columns?: boolean
    onRemoveItem?: (key: string) => void
    pickContext?: TradePickContext
    showPickDirection?: boolean
    /** A React Native style from a caller that has not converted yet. */
    style?: Parameters<typeof domStyle>[0]
}

export function MultiTeamTradeOverview({ participants, items, compact = false, columns = false, onRemoveItem, pickContext, showPickDirection = true, style }: MultiTeamTradeOverviewProps) {
    const { incomingByMember, participantLabels } = useMemo(() => {
        const labels = new Map(participants.map((participant) => [participant.memberId, participant.label]))
        const incoming = new Map<string, TradeFlowItem[]>()
        for (const item of orderTradeAssets(items, item => item.pick ?? { kind: item.player ? 'player' : 'faab', tradeValue: item.tradeValue, playerName: item.label, playerId: item.playerId })) {
            const bucket = incoming.get(item.toMemberId)
            if (bucket) bucket.push(item)
            else incoming.set(item.toMemberId, [item])
        }
        return { incomingByMember: incoming, participantLabels: labels }
    }, [items, participants])

    return (
        <div className={cx(styles.root, columns && styles.rootColumns)} style={domStyle(style)}>
            {participants.map((participant) => {
                const incoming = incomingByMember.get(participant.memberId) ?? []
                const label = participant.label === 'You' ? 'You get' : `${participant.label} gets`

                return (
                    <div
                        key={participant.memberId}
                        className={cx(styles.section, columns && styles.sectionColumn)}
                    >
                        <SectionBand
                            label={label}
                            detail={participant.statusLabel ? (
                                <div className={cx(styles.status, participant.statusComplete && styles.statusComplete)}>
                                    <MaterialIcons
                                        name={participant.statusComplete ? 'check-circle' : 'schedule'}
                                        size={14}
                                        color={participant.statusComplete ? colors.successText : colors.textMuted}
                                    />
                                    <span className={cx(styles.statusText, participant.statusComplete && styles.statusTextComplete)}>
                                        {participant.statusLabel}
                                    </span>
                                </div>
                            ) : undefined}
                        />
                        {incoming.length === 0 ? (
                            <span className={styles.empty}>Nothing yet</span>
                        ) : incoming.map((item, index) => (
                            <div key={item.key} className={cx(styles.assetRow, compact && styles.assetRowCompact, index > 0 && styles.assetDivider)}>
                                {item.player ? <TradePlayerLink {...item.player} stats={[typeof item.player.stats === 'string' ? item.player.stats : null, `From ${participantLabels.get(item.fromMemberId) ?? 'Unknown team'}`, item.detail].filter(Boolean).join(' · ')} /> : (
                                    <div className={styles.assetCopy}>
                                        {item.pick ? <TradePickLabel pick={item.pick} context={pickContext} showDirection={showPickDirection} lines={2} /> : <span className={styles.assetLabel}>{item.label}</span>}
                                        <span className={styles.assetSource}>
                                            From {participantLabels.get(item.fromMemberId) ?? 'Unknown team'}
                                            {item.detail ? ` · ${item.detail}` : ''}
                                        </span>
                                    </div>
                                )}
                                {onRemoveItem ? (
                                    <button type="button" className={styles.removeAsset}
                                        onClick={() => onRemoveItem(item.key)}
                                        aria-selected
                                        aria-label={`Remove ${item.pick ? tradePickSpokenLabel(item.pick, pickContext, showPickDirection) : item.label} sent by ${participantLabels.get(item.fromMemberId) ?? 'Unknown team'} from trade`}>
                                        <span className={styles.removeAssetText}>Remove</span>
                                    </button>
                                ) : null}
                            </div>
                        ))}
                    </div>
                )
            })}
        </div>
    )
}
