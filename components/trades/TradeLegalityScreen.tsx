import { useCallback, useId, useLayoutEffect, useRef, type ComponentProps, type ReactNode, type RefObject } from 'react'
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
    replaced: 'This offer changed.',
    ended: 'This offer is no longer open.',
}

export function TradeLegalityScreen({ trade, memberId, teams, loading, sendBlock, saving, error, onRetry, onClose, onSubmit, mode, editor, retrying = false, scrollPosition, value, pinnedPlan }: {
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
    pinnedPlan?: ReactNode
}) {
    const planId = useId()
    const showPlan = mode === 'propose' && Boolean(pinnedPlan)
    const scrollRef = useRef<VirtualListRef>(null)
    const latestScrollPosition = useRef(scrollPosition)
    const viewportHeight = useRef(0)
    const contentHeight = useRef(0)
    const lastOffset = useRef(0)
    const sawScroll = useRef(false)
    const restoreTarget = useRef<number | null>(null)
    const restoreDone = useRef(false)
    // Restores a returning scroll position once when content is tall enough without overriding later user or focus scrolls.
    const applyRestore = useCallback(() => {
        const target = restoreTarget.current
        if (restoreDone.current || target === null) return
        scrollRef.current?.scrollTo({ y: target, animated: false })
        if (viewportHeight.current > 0 && contentHeight.current - viewportHeight.current >= target) {
            restoreDone.current = true
            restoreTarget.current = null
        }
    }, [])
    const cancelRestore = useCallback(() => {
        if (restoreDone.current) return
        restoreDone.current = true
        restoreTarget.current = null
        if (sawScroll.current && latestScrollPosition.current) latestScrollPosition.current.current = lastOffset.current
    }, [])
    const handleViewportResize = useCallback((height: number) => {
        viewportHeight.current = height
        applyRestore()
    }, [applyRestore])
    const handleContentResize = useCallback((height: number) => {
        contentHeight.current = height
        applyRestore()
    }, [applyRestore])
    useLayoutEffect(() => {
        if (!scrollPosition) return
        latestScrollPosition.current = scrollPosition
        if (!restoreDone.current) {
            if (restoreTarget.current === null) {
                if (scrollPosition.current > 0) restoreTarget.current = scrollPosition.current
                else restoreDone.current = true
            }
            applyRestore()
        } else if (sawScroll.current) {
            scrollPosition.current = lastOffset.current
        }
    }, [scrollPosition, applyRestore])
    const own = teams.find(team => team.memberId === memberId)
    const legal = isTradeRosterLegal(own)
    // The error below already says the check stopped and offers Retry.
    const failed = Boolean(error) && loading && !sendBlock && !retrying
    const ready = !loading && !sendBlock && !saving && (retrying || !error && legal)
    const [action, progress] = mode === 'propose' ? ['Send', 'Sending…']
        : trade.status === 'accepted' ? ['Save', 'Saving…'] : ['Accept', 'Accepting…']
    return <div className={styles.root} data-testid="trade-legality-screen"
        onKeyDown={cancelRestore} onPointerDown={cancelRestore} onWheel={cancelRestore}
        onFocus={event => { if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) cancelRestore() }}>
        <PageHeader title="Review trade" onBack={onClose} backLabel="Close trade review"
            actions={<button type="button" onClick={onSubmit} disabled={!ready} className={ready ? styles.submit : styles.submitDisabled}
                aria-label={action} aria-busy={saving} aria-describedby={showPlan ? planId : undefined}
                data-testid={mode === 'propose' ? 'trade-confirm-submit' : 'trade-confirm-accept'}>
                <span className={ready ? styles.submitText : styles.submitTextDisabled}>{saving ? progress : action}</span>
            </button>} />
        {showPlan && <div id={planId}>{pinnedPlan}</div>}
        <PageScrollView ref={scrollRef} contentClassName={styles.content}
            onViewportResize={handleViewportResize}
            onScroll={({ offset }) => {
                sawScroll.current = true
                lastOffset.current = offset
                if (restoreDone.current && latestScrollPosition.current) latestScrollPosition.current.current = offset
            }}
            onContentResize={handleContentResize}>
            <TradeCard trade={trade} myMemberId={memberId} tab="offers" acting={saving} reviewMode={mode}
                onAccept={onSubmit} onReject={onClose} onVeto={onClose} onWithdraw={onClose} onUndoAcceptance={onClose} onAnalyze={onClose} />
            {value}
            <div className={styles.status} aria-live="polite" data-testid="trade-roster-status">
                {failed ? null : <span className={cx(styles.statusTitle, sendBlock ? styles.danger : loading ? styles.checking : legal ? styles.valid : styles.danger)}>
                    {sendBlock ? sendBlockMessages[sendBlock] : loading ? 'Checking roster…' : legal ? 'Valid roster' : 'Invalid roster'}
                </span>}
                {sendBlock === 'unavailable' ? <span className={styles.meta}>• Close this review and remove them before you send.</span>
                    : sendBlock === 'replaced' ? <span className={styles.meta}>• Close this review to reopen it.</span>
                    : !sendBlock && !loading && !legal && own ? tradeRosterReasons(own).map(reason => <span key={reason} className={styles.reason}>• {reason}</span>) : null}
            </div>
            {error ? <ErrorBanner message={error} onRetry={onRetry} /> : null}
            <TradeRosterPlanEditor {...editor} preview={own} disabled={saving || !own} />
        </PageScrollView>
    </div>
}
