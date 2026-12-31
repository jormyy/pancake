import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { ErrorBanner } from '@/components/ui/ErrorBanner'
import { useStartsOverOnReturn } from '@/contexts/kept-tab'
import { confirmTarget, type Confirmed } from '@/lib/confirmed-action'
import { isOnline } from '@/lib/lifecycle'
import { serverClockOffset } from '@/lib/server-clock'
import { getErrorMessage } from '@/lib/shared/errors'
import { withdrawTrade, type Trade } from '@/lib/trades'
import styles from './TradeReviewCancellation.module.css'

export function TradeReviewCancellation({ trade, memberId, onConfirmed, disabled }: { trade: Trade; memberId: string; onConfirmed?: () => void; disabled?: boolean }) {
    const active = useRef(true)
    const locked = useRef(disabled)
    locked.current = disabled
    const pending = useRef(false)
    const [saving, setSaving] = useState(false)
    const [cancelled, setCancelled] = useState(false)
    const [error, setError] = useState<string | null>(null)
    useStartsOverOnReturn(saving)
    useEffect(() => {
        active.current = true
        return () => { active.current = false }
    }, [])
    const cancel = async (confirmedId: Confirmed<'withdraw'>) => {
        if (!active.current || pending.current || locked.current || !isOnline()) return
        if (!trade.vetoWindowExpiresAt || Date.parse(trade.vetoWindowExpiresAt) <= Date.now() + serverClockOffset()) return
        pending.current = true
        setSaving(true)
        setError(null)
        try {
            await withdrawTrade(confirmedId, memberId)
            if (active.current) { setCancelled(true); onConfirmed?.() }
        } catch (cause) {
            if (active.current) setError(getErrorMessage(cause))
        } finally {
            pending.current = false
            if (active.current) setSaving(false)
        }
    }
    const requestCancel = () => confirmTarget('withdraw', trade.id, 'Cancel trade?', 'Both rosters stay unchanged. Saved roster choices will not run.', cancel, 'Cancel trade')
    if (cancelled) return <span className={styles.notice}>Trade cancelled. Saved roster choices did not run.</span>
    if (trade.status !== 'accepted' || trade.proposerMemberId !== memberId || !trade.vetoWindowExpiresAt || Date.parse(trade.vetoWindowExpiresAt) <= Date.now() + serverClockOffset()) return null
    return <>
        {error ? <ErrorBanner message={error} onRetry={requestCancel} /> : null}
        <Button title="Cancel trade" variant="secondary" disabled={saving || disabled} loading={saving}
            onClick={requestCancel} />
    </>
}
