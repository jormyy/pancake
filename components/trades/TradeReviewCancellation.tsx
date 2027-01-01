import { useRef, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { ErrorBanner } from '@/components/ui/ErrorBanner'
import { useStartsOverOnReturn } from '@/contexts/kept-tab'
import { useOfferClock } from '@/hooks/use-offer-clock'
import { useScope } from '@/hooks/use-scope'
import { showAlert, showSuccess } from '@/lib/alert'
import { confirmTarget } from '@/lib/confirmed-action'
import { isOnline } from '@/lib/lifecycle'
import { serverClockOffset } from '@/lib/server-clock'
import { getErrorMessage } from '@/lib/shared/errors'
import { withdrawTrade, type Trade } from '@/lib/trades'

export function TradeReviewCancellation({
    trade,
    memberId,
    onConfirmed,
    disabled,
}: {
    trade: Trade
    memberId: string
    onConfirmed?: () => void
    disabled?: boolean
}) {
    const owner = useScope(trade.id, memberId)
    const review = useScope(
        trade.id,
        memberId,
        trade.proposerMemberId,
        trade.status,
        trade.version,
        trade.replacedByTradeId,
        trade.vetoWindowExpiresAt,
        disabled,
    )
    const now = useOfferClock([trade.vetoWindowExpiresAt])
    const deadline = Date.parse(trade.vetoWindowExpiresAt ?? '')
    const locked = useRef(disabled)
    locked.current = disabled
    const pending = useRef(false)
    const [saving, setSaving] = useState(false)
    const [cancelled, setCancelled] = useState(false)
    const [error, setError] = useState<string | null>(null)
    useStartsOverOnReturn(saving)

    const requestCancel = () => {
        const decision = review.latest()
        // The dialog can outlive the row, and a suspended tab can resume before its deadline timer fires.
        const available = () => {
            const open = deadline > Date.now() + serverClockOffset()
            if (open && decision.live()) return true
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
                if (pending.current || locked.current || !isOnline() || !available()) return
                const savingTrade = owner.ticket()
                pending.current = true
                setSaving(true)
                setError(null)
                try {
                    await withdrawTrade(confirmedId, memberId)
                    // A refresh can change the trade before this reply arrives. Its outcome still belongs to the press.
                    savingTrade.commit(() => {
                        setCancelled(true)
                        showSuccess('Trade cancelled', 'Saved roster choices did not run.')
                        onConfirmed?.()
                    })
                } catch (cause) {
                    savingTrade.commit(() => setError(getErrorMessage(cause)))
                } finally {
                    pending.current = false
                    savingTrade.commit(() => setSaving(false))
                }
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
