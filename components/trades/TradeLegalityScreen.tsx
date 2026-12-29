import { useRef, type ComponentProps, type ReactNode, type RefObject } from 'react'
import { ErrorBanner, PageHeader } from '@/components/ui'
import { PageScrollView } from '@/components/ui/PageScrollView'
import type { VirtualListRef } from '@/components/ui/VirtualList'
import { cx } from '@/lib/cx'
import styles from './TradeLegalityScreen.module.css'
import { isTradeRosterLegal } from '@/lib/trade-legality-step'
import { tradeRosterReasons } from '@/lib/trade-roster-status'
import type { Trade, TradeRosterPreview } from '@/lib/trades'
import { TradeCard } from './TradeCard'
import { TradeRosterPlanEditor } from './TradeRosterPlanEditor'

const sendBlockMessages = {
    offline: 'You’re offline. Reconnect to send.',
    closed: 'Trading is closed in this league.',
    snapshot: 'Reconnect and refresh trades to confirm.',
    unavailable: 'Unavailable players or picks',
}

export function TradeLegalityScreen({ trade, memberId, teams, loading, sendBlock, saving, error, onRetry, onClose, onSubmit, mode, editor, retrying = false, scrollPosition, value }: {
    trade: Trade
    memberId: string
    teams: TradeRosterPreview[]
    loading: boolean
    sendBlock?: keyof typeof sendBlockMessages
    saving: boolean
    error: string | null
    onRetry: () => void
    onClose: () => void
    onSubmit: () => void
    retrying?: boolean
    scrollPosition?: RefObject<number>
    mode: 'propose' | 'accept'
    editor: ComponentProps<typeof TradeRosterPlanEditor>
    value?: ReactNode
}) {
    const scrollRef = useRef<VirtualListRef>(null)
    const own = teams.find(team => team.memberId === memberId)
    const legal = isTradeRosterLegal(own)
    const ready = !loading && !sendBlock && !saving && (retrying || !error && legal)
    const [action, progress] = mode === 'propose' ? ['Send', 'Sending…']
        : trade.status === 'accepted' ? ['Save', 'Saving…'] : ['Accept', 'Accepting…']
    return <div className={styles.root} data-testid="trade-legality-screen">
        <PageHeader title="Review trade" onBack={onClose} backLabel="Close trade review"
            actions={<button type="button" onClick={onSubmit} disabled={!ready} className={ready ? styles.submit : styles.submitDisabled}
                aria-label={action} aria-busy={saving}
                data-testid={mode === 'propose' ? 'trade-confirm-submit' : 'trade-confirm-accept'}>
                <span className={ready ? styles.submitText : styles.submitTextDisabled}>{saving ? progress : action}</span>
            </button>} />
        <PageScrollView ref={scrollRef} contentClassName={styles.content}
            onScroll={({ offset }) => { if (scrollPosition) scrollPosition.current = offset }}
            onContentResize={() => { if (scrollPosition) scrollRef.current?.scrollTo({ y: scrollPosition.current, animated: false }) }}>
            <TradeCard trade={trade} myMemberId={memberId} tab="offers" acting={saving} reviewMode={mode}
                onAccept={onSubmit} onReject={onClose} onVeto={onClose} onWithdraw={onClose} onUndoAcceptance={onClose} onAnalyze={onClose} />
            {value}
            <div className={styles.status} aria-live="polite" data-testid="trade-roster-status">
                <span className={cx(styles.statusTitle, sendBlock ? styles.danger : loading ? styles.checking : legal ? styles.valid : styles.danger)}>
                    {sendBlock ? sendBlockMessages[sendBlock] : loading ? 'Checking roster…' : legal ? 'Valid roster' : 'Invalid roster'}
                </span>
                {sendBlock === 'unavailable' ? <span className={styles.meta}>• Close this review and remove them before you send.</span>
                    : !sendBlock && !loading && !legal && own ? tradeRosterReasons(own).map(reason => <span key={reason} className={styles.reason}>• {reason}</span>) : null}
            </div>
            {error ? <ErrorBanner message={error} onRetry={onRetry} /> : null}
            <TradeRosterPlanEditor {...editor} preview={own} disabled={saving || !own} />
        </PageScrollView>
    </div>
}
