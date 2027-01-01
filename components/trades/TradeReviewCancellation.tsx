import { useState } from 'react'
import { Button } from '@/components/ui/Button'
import { ErrorBanner } from '@/components/ui/ErrorBanner'
import { useStartsOverOnReturn } from '@/contexts/kept-tab'
import { useOfferClock } from '@/hooks/use-offer-clock'
import { useFacts } from '@/hooks/use-facts'
import { useScope } from '@/hooks/use-scope'
import { useSending } from '@/hooks/use-sending'
import { showAlert, showSuccess } from '@/lib/alert'
import { decide, OFFLINE } from '@/lib/decision'
import { confirmTarget } from '@/lib/confirmed-action'
import { isOnline } from '@/lib/lifecycle'
import { serverClockOffset } from '@/lib/server-clock'
import { isSending } from '@/lib/sending'
import { getErrorMessage, UnconfirmedError } from '@/lib/shared/errors'
import { withdrawTrade, type Trade } from '@/lib/trades'

export function TradeReviewCancellation({
    trade,
    memberId,
    onConfirmed,
    disabled,
}: {
    trade: Trade
    memberId: string
    onConfirmed?: () => unknown
    disabled?: boolean
}) {
    const owner = useScope(trade.id, memberId)
    const facts = useFacts({
        member: memberId,
        [`trade:${trade.id}`]: [
            trade.proposerMemberId,
            trade.status,
            trade.version,
            trade.replacedByTradeId,
            trade.vetoWindowExpiresAt,
        ],
    })
    const now = useOfferClock([trade.vetoWindowExpiresAt])
    const deadline = Date.parse(trade.vetoWindowExpiresAt ?? '')
    const { target: changing, free, run: send } = useSending(`trades:${memberId}`)
    const saving = isSending(changing, trade.id)
    const [cancelled, setCancelled] = useState(false)
    const [error, setError] = useState<string | null>(null)
    useStartsOverOnReturn(saving)

    const requestCancel = () => {
        const reviewed = facts.ticket(`trade:${trade.id}`)
        const decision = decide('cancel the trade', facts.ticket())
        if (!free(decision, trade.id)) return
        // The dialog can outlive the row, and a suspended tab can resume before its deadline timer fires.
        const available = () => {
            const open = deadline > Date.now() + serverClockOffset()
            if (open && reviewed.same()) return true
            showAlert(
                'Trade not cancelled',
                open
                    ? 'The trade changed. Review its latest status.'
                    : 'The review window has ended.',
            )
            return false
        }
        if (!available()) return
        confirmTarget(
            'withdraw',
            trade.id,
            'Cancel trade?',
            'Both rosters stay unchanged. Saved roster choices will not run.',
            async (confirmedId) => {
                if (!decision.stands() || !available()) return
                if (!isOnline()) { decision.stop(OFFLINE); return }
                await send(decision, trade.id, async write => {
                    const savingTrade = owner.ticket()
                    setError(null)
                    try {
                        await write(() => withdrawTrade(confirmedId, memberId))
                    } catch (cause) {
                        if (cause instanceof UnconfirmedError || !savingTrade.commit(() => setError(getErrorMessage(cause)))) decision.fail(cause)
                        return
                    }
                    // A refresh can change the trade before this reply arrives. Its outcome still belongs to the press.
                    if (!savingTrade.commit(() => {
                        setCancelled(true)
                        showSuccess('Trade cancelled', 'Saved roster choices did not run.')
                    })) return
                    await onConfirmed?.()
                })
            },
            'Cancel trade',
        )
    }
    if (
        cancelled ||
        trade.status !== 'accepted' ||
        trade.proposerMemberId !== memberId ||
        trade.replacedByTradeId ||
        !(deadline > now)
    )
        return null
    return (
        <>
            {error ? <ErrorBanner message={error} onRetry={requestCancel} /> : null}
            <Button
                title="Cancel trade"
                variant="secondary"
                disabled={saving || disabled}
                loading={saving}
                onClick={requestCancel}
            />
        </>
    )
}
