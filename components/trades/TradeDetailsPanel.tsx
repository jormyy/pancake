import { formatLeagueDateTime } from '@/lib/timezone'
import { useState } from 'react'
import { SavedTradeEstimate } from '@/components/trades/SavedTradeEstimate'
import { useLeagueContext } from '@/contexts/league-context'
import { PendingTradeRosterPlan } from './PendingTradeRosterPlan'
import { tradePickContext } from '@/lib/trade-pick-label'
import { TradeReviewCancellation } from './TradeReviewCancellation'
import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { MotionPressable } from '@/components/Motion'
import { MultiTeamTradeOverview } from '@/components/trades/MultiTeamTradeOverview'
import {
    AssetList,
    StatusChip,
    TradeActionButtons,
    tradeCardModel,
    tradeFlowItem,
    type TradeCardActions,
    type TradeCardContext,
} from '@/components/trades/TradeCard'
import { spacing } from '@/constants/tokens'
import styles from './TradeDetailsPanel.module.css'

export function TradeDetailsPanel({
    context,
    actions,
    onAnalyze,
    analysisDisabled = actions.acting,
    showHeader = true,
}: {
    context: TradeCardContext
    actions: TradeCardActions
    onAnalyze: () => void
    analysisDisabled?: boolean

    showHeader?: boolean
}) {
    const { currentLeague } = useLeagueContext()
    const { trade, myMemberId } = context
    const model = tradeCardModel({ ...context, timezone: currentLeague?.timezone })
    const pickContext = tradePickContext(trade, myMemberId)
    const [editingTradeId, setEditingTradeId] = useState<string | null>(null)
    const [confirmedTradeId, setConfirmedTradeId] = useState<string | null>(null)
    const confirmed = confirmedTradeId === trade.id
    const previewActions = currentLeague && !confirmed ? { ...actions, onAccept: () => setEditingTradeId(trade.id) } : actions
    const proposed = `Proposed by ${trade.proposerMemberId === myMemberId ? 'you' : trade.proposerTeamName} · ${formatLeagueDateTime(trade.proposedAt, currentLeague?.timezone)}`

    return (
        <Card style={{ gap: spacing.lg }} elevated="none">
            {showHeader ? (
                <div className={styles.header}>
                    <span className={styles.title}>{model.opponentName}</span>
                    <StatusChip model={model} />
                </div>
            ) : null}
            <span className={styles.meta}>{[proposed, ...model.meta].join(' · ')}</span>

            {trade.isMultiTeam ? (
                <MultiTeamTradeOverview
                    pickContext={pickContext}
                    compact
                    participants={trade.participants.map((participant) => ({
                        memberId: participant.memberId,
                        label: participant.memberId === myMemberId ? 'You' : participant.teamName,
                        statusLabel: participant.acceptedAt ? 'Accepted' : 'Waiting',
                        statusComplete: participant.acceptedAt != null,
                    }))}
                    items={trade.routedItems.flatMap((item, index) => tradeFlowItem(item, index) ?? [])}
                />
            ) : (
                <div className={styles.sides}>
                    <AssetList items={model.receives} label={model.receiveLabel} pickContext={pickContext} />
                    <AssetList items={model.gives} label={model.giveLabel} pickContext={pickContext} />
                </div>
            )}

            {trade.notes ? (
                <div className={styles.note}>
                    <span className={styles.noteLabel}>Note</span>
                    <span className={styles.noteText}>{trade.notes}</span>
                </div>
            ) : null}

            {trade.completionFailureReason ? <span className={styles.failure}>{trade.completionFailureReason}</span> : null}
            <SavedTradeEstimate trade={trade} myMemberId={context.myMemberId} />
            {trade.status === 'accepted' && trade.completionFailureReason && (trade.proposerMemberId === myMemberId || trade.recipientMemberId === myMemberId || trade.participants.some(participant => participant.memberId === myMemberId)) ? <>
                <span className={styles.noteLabel}>Needs attention</span>
                <Button title="Make it legal" onPress={() => setEditingTradeId(trade.id)} />
            </> : null}
            {editingTradeId === trade.id ? <PendingTradeRosterPlan key={`${trade.id}:${myMemberId}`} trade={trade} memberId={myMemberId} onCancel={() => setEditingTradeId(null)}
                onConfirmed={() => { setEditingTradeId(null); setConfirmedTradeId(trade.id) }} /> : null}
            {confirmed ? <span className={styles.noteText}>Roster choices saved. Waiting for review and execution.</span>
                : <TradeActionButtons trade={trade} model={model} actions={previewActions} />}
            <TradeReviewCancellation key={`cancel:${trade.id}:${myMemberId}`} trade={trade} memberId={myMemberId} />
            <MotionPressable
                className={styles.analyze}
                onPress={onAnalyze}
                disabled={analysisDisabled}
                accessibilityLabel="Revalue this trade with current inputs"
            >
                <span className={styles.analyzeText}>Revalue with current inputs</span>
            </MotionPressable>
        </Card>
    )
}
