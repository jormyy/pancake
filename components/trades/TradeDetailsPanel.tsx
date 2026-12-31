import { formatLeagueDateTime } from '@/lib/timezone'
import { useContext, useState } from 'react'
import { ReturningAcceptance } from '@/hooks/use-trade-player-return'
import { isTradeParticipant, needsMemberAcceptance } from '@/lib/trade-perspective'
import { tradeRosterPlanKey } from '@/lib/trade-roster-preview'
import { SavedTradeEstimate } from '@/components/trades/SavedTradeEstimate'
import { useLeagueContext } from '@/contexts/league-context'
import { PendingTradeRosterPlan } from './PendingTradeRosterPlan'
import { tradePickContext } from '@/lib/trade-pick-label'
import { TradeReviewCancellation } from './TradeReviewCancellation'
import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { PressButton } from '@/components/Motion'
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

export function ChangedOffer({ onReopen }: { onReopen: () => void }) {
    return <div className={styles.note}>
        <span className={styles.noteText} role="status">This offer changed. Reopen it to see the current version.</span>
        <Button title="Reopen offer" onClick={onReopen} />
    </div>
}

export function TradeDetailsPanel({
    context,
    actions,
    onAnalyze,
    onConfirmed,
    onReopen,
    analysisDisabled = actions.acting,
    showHeader = true,
}: {
    context: TradeCardContext
    actions: TradeCardActions
    onAnalyze: () => void
    onConfirmed?: () => void
    onReopen?: () => void
    analysisDisabled?: boolean

    showHeader?: boolean
}) {
    const { currentLeague, online } = useLeagueContext()
    const { trade, myMemberId } = context
    const model = tradeCardModel({ ...context, timezone: currentLeague?.timezone })
    const pickContext = tradePickContext(trade, myMemberId)
    const returning = useContext(ReturningAcceptance)
    const [editor, setEditor] = useState<{ tradeId: string; initial?: typeof returning } | null>()
    const matches = returning && needsMemberAcceptance(trade, myMemberId) && returning.tradeKey === tradeRosterPlanKey(trade)
    // The cached offer can predate an Undo. Consume the return once, after the decision is live.
    if (editor === undefined && returning && !actions.acting) setEditor(matches ? { tradeId: trade.id, initial: returning } : null)
    const editing = editor?.tradeId === trade.id && (!editor.initial || (editor.initial === returning && matches))
    const openEditor = () => setEditor({ tradeId: trade.id })
    const [confirmedTradeId, setConfirmedTradeId] = useState<string | null>(null)
    const confirmed = confirmedTradeId === trade.id
    const previewActions = currentLeague && !confirmed ? { ...actions, onAccept: openEditor } : actions
    const showPlan = trade.status === 'accepted' && isTradeParticipant(trade, myMemberId) &&
        (trade.rosterFix || (context.tab === 'history' && trade.completionFailureReason))
    const proposed = `Proposed by ${trade.proposerMemberId === myMemberId ? 'you' : trade.proposerTeamName} · ${formatLeagueDateTime(trade.proposedAt, currentLeague?.timezone)}`

    return (
        <Card style={{ gap: spacing.lg }} elevated="none">
            {onReopen && <ChangedOffer onReopen={onReopen} />}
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

            {!trade.rosterFix && trade.completionFailureReason ? <span className={styles.failure}>{trade.completionFailureReason}</span> : null}
            <SavedTradeEstimate trade={trade} myMemberId={context.myMemberId} />
            {showPlan ? <>
                <span className={styles.noteLabel}>Needs attention</span>
                <Button title="Make it legal" disabled={actions.acting} onClick={openEditor} />
            </> : null}
            {editing ? <PendingTradeRosterPlan key={`${trade.id}:${myMemberId}`} initial={editor.initial}
                trade={trade} memberId={myMemberId} disabled={actions.acting} onCancel={() => setEditor(null)}
                onConfirmed={() => { setEditor(null); setConfirmedTradeId(trade.id); onConfirmed?.() }} /> : null}
            {confirmed ? <span className={styles.noteText}>Roster choices saved. Waiting for review and execution.</span>
                : <TradeActionButtons trade={trade} model={model} actions={previewActions} />}
            <TradeReviewCancellation key={`cancel:${trade.id}:${myMemberId}`} trade={trade} memberId={myMemberId} disabled={online === false || (context.tab === 'offers' && actions.acting)} onConfirmed={onConfirmed} />
            <PressButton
                className={styles.analyze}
                onClick={onAnalyze}
                disabled={analysisDisabled}
                aria-label="Revalue this trade with current inputs"
            >
                <span className={styles.analyzeText}>Revalue with current inputs</span>
            </PressButton>
        </Card>
    )
}
