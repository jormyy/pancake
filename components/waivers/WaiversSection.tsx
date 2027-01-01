import { useScreenView } from '@/hooks/use-screen-view'
import { cachedScreenView } from '@/lib/cache/screen-cache'
import { listenForMemberClaimsChanges } from '@/lib/claim-updates'
import { screenScope } from '@/lib/cache/screen-scope'
import type { RosterView } from '@/lib/cache/view-types'
import { useAuth } from '@/hooks/use-auth'
import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { TabEntryContext } from '@/contexts/kept-tab'
import { BeforeTradePlayer, useTradePlayerReturn } from '@/hooks/use-trade-player-return'
import { useRouter } from '@/lib/navigation'
import { useLeagueContext } from '@/contexts/league-context'
import { useOnlineStatus } from '@/hooks/use-online-status'
import { useFacts } from '@/hooks/use-facts'
import { useRosterConfirmation } from '@/hooks/use-roster-confirmation'
import { useSending } from '@/hooks/use-sending'
import { showAlert } from '@/lib/alert'
import { decide, type Decision } from '@/lib/decision'
import { isSending } from '@/lib/sending'
import { UnconfirmedError } from '@/lib/shared/errors'
import { feedbackBridge } from '@/components/ui/feedback'
import { RosterClaimItem } from '@/components/roster/RosterItems'
import { Button, Card, usePageMetrics } from '@/components/ui'
import { SectionBand } from '@/components/ui/SectionBand'
import { acknowledgeWaiverEdits, unreadWaiverEdits, cancelWaiverClaim, claimProcessDateLabel, editWaiverBid, reorderWaiverClaim, scheduledClaimRunAt, type WaiverClaim } from '@/lib/waivers'
import { ScrollArea } from '@/components/ui/ScrollArea'
import { ScreenStatusOverlay, ScreenStatusProvider, useScreenStatusScroll } from '@/components/ui/ScreenStatusOverlay'
import { scrollMetrics } from '@/components/ui/VirtualList'
import { spacing } from '@/constants/tokens'
import styles from './WaiversSection.module.css'

const clearClaimSuccess = () => feedbackBridge.api?.clearSuccess()
const SUMMARY = { gap: spacing.lg }
const SECTION = { overflow: 'hidden' as const }
const EDIT_ACTION = { marginInline: spacing.lg, marginBottom: spacing.lg }

function useResultReturn(userId: string | undefined, scope: string, ready: boolean) {
    const entry = useContext(TabEntryContext)
    const scroll = useRef<HTMLDivElement>(null)
    const { view: returned, remember, restore } = useTradePlayerReturn(JSON.stringify(['waivers', userId, scope, entry]))
    const restored = useRef(false)
    useLayoutEffect(() => {
        if (!ready || !returned || restored.current || !scroll.current) return
        restored.current = true
        restore(scroll.current)
        const focus = returned.profileFocus
        if (focus) {
            const row = document.getElementById(focus.rowId)
            const target = row?.querySelector<HTMLButtonElement>(`button[aria-label="${CSS.escape(focus.label)}"]`)
            target?.focus({ preventScroll: true })
        }
    }, [ready, restore, returned])
    const rememberResult = () => {
        const list = scroll.current
        if (!list) return
        const focused = list.querySelector('button:focus-visible')
        // A player can appear on both sides of different results. Restore only the original keyboard target.
        const rowId = focused?.closest('[id^="waiver-result-"]')?.id
        const label = focused?.getAttribute('aria-label')
        remember({ scrollTop: list.scrollTop, profileFocus: rowId && label ? { rowId, label } : undefined })
    }
    return { scroll, rememberResult }
}

type Props = { active: boolean; onFindPlayer: () => void }

export function WaiversSection(props: Props) {
    // Browse and Waivers stay mounted together. Each notice must reserve room only in its own scroller.
    return <ScreenStatusProvider><WaiverList {...props} /></ScreenStatusProvider>
}

function WaiverList({ active, onFindPlayer }: Props) {
    const status = useScreenStatusScroll()
    const { current, currentLeague } = useLeagueContext()
    const { padX } = usePageMetrics()
    const { user } = useAuth()
    const router = useRouter()
    const online = useOnlineStatus()
    const memberId = current?.id
    const leagueId = currentLeague?.id
    const scope = `${leagueId}:${memberId}`
    const currentScope = useRef(scope)
    currentScope.current = scope
    const selected = user && memberId && leagueId ? screenScope('roster', leagueId, memberId, { section: 'waivers' }, user.id) : null
    const view = useScreenView<RosterView>(selected, active)
    const refreshView = view.refresh
    const edits = useSyncExternalStore(
        useCallback(listener => memberId ? listenForMemberClaimsChanges(memberId, listener) : () => {}, [memberId]),
        () => selected ? unreadWaiverEdits(selected) : undefined,
    )
    const cached = selected && edits ? cachedScreenView<RosterView>(selected) : undefined
    const needsRead = edits && (!cached || cached.dirty)
    const awaiting = needsRead || cached?.value !== view.data ? edits : undefined
    useLayoutEffect(() => {
        if (selected && edits && !awaiting) acknowledgeWaiverEdits(selected, edits)
    }, [selected, edits, awaiting])
    useEffect(() => {
        if (active && needsRead) void refreshView(true)
    }, [active, edits, needsRead, refreshView])
    const shown = useRef(false)
    useLayoutEffect(() => {
        shown.current = active
        return () => { shown.current = false }
    }, [active])
    const rejectedBid = useRef<HTMLInputElement>(null)
    const [mutationError, setMutationError] = useState<{ scope: string; message: string; bidId?: string } | null>(null)
    if (mutationError && mutationError.scope !== scope) setMutationError(null)
    const error = mutationError?.message ?? view.error?.message ?? null
    const setError = (message: string | null, bidId?: string) => {
        if (currentScope.current === scope) setMutationError(message === null ? null : { scope, message, bidId })
    }
    const loading = view.loading
    const refresh = useCallback(async () => { await refreshView(true) }, [refreshView])
    const { target: changing, free, run: send } = useSending(memberId ? `claim:${memberId}` : null, refresh)
    const data = view.data ? { scope, claims: view.data.claims, state: view.data.transactionState, priority: view.data.waiverPriority } : null
    const retry = () => {
        if (mutationError?.bidId) {
            setError(null)
            rejectedBid.current?.focus()
            rejectedBid.current?.select()
        }
        void refresh()
    }
    const targetOf = ({ id, playerId }: WaiverClaim) => `${playerId}+${id}`
    const mutate = async (claim: WaiverClaim, decision: Decision, operation: () => Promise<unknown>, kind?: 'bid') => {
        let saved = false
        await send(decision, targetOf(claim), async write => {
            try {
                await write(operation)
                setError(null)
                if (currentScope.current === scope) await refresh()
                saved = currentScope.current === scope
                return true
            } catch (cause) {
                // The refresh after it would clear the message in the list.
                if (cause instanceof UnconfirmedError) { decision.fail(cause); return }
                setError(cause instanceof Error ? cause.message : 'Could not update this claim. Try again.', kind === 'bid' ? claim.id : undefined)
                if (!shown.current) decision.fail(cause)
            }
        })
        return saved
    }
    const visible = data?.scope === scope ? data : null
    const pending = visible?.claims.filter(claim => claim.status === 'pending') ?? []
    const results = visible?.claims.filter(claim => claim.status !== 'pending') ?? []
    const { scroll, rememberResult } = useResultReturn(user?.id, scope, active && !!visible)
    const timezone = currentLeague?.timezone
    const confirmCancellation = useRosterConfirmation(useFacts({
        member: memberId, league: leagueId, timezone,
        ...Object.fromEntries((visible?.claims ?? []).map(claim => [`claim:${claim.id}`, [claim.status, claim.processDate]])),
    }))
    const cancel = (claim: WaiverClaim) => {
        if (!active || !memberId || !leagueId || claim.status !== 'pending') return
        const decision = decide(`cancel the claim for ${claim.playerName}`)
        if (!free(decision, targetOf(claim))) return
        const offline = online ? '' : 'We’ll send this when you reconnect. You can’t undo it. '
        void confirmCancellation(claim.id, {
            title: `Cancel claim for ${claim.playerName}?`,
            message: `${offline}This claim loses its place. A new claim goes last and could miss the cutoff, letting another team get the player.`,
            cancelText: 'Keep claim',
            confirmText: 'Cancel claim',
        }, confirmedId => {
            if (scheduledClaimRunAt(claim.processDate, timezone).getTime() <= Date.now()) {
                showAlert('Claim not cancelled', 'The cutoff has passed.')
                return
            }
            void mutate(claim, decision, () => cancelWaiverClaim(confirmedId, memberId, leagueId, claim.playerId))
        }, ['timezone', `claim:${claim.id}`])
    }
    const renderClaim = (claim: WaiverClaim) => <div key={claim.id} className={styles.claim}
        aria-hidden={awaiting?.has(claim.id)} inert={awaiting?.has(claim.id)}
        style={awaiting?.has(claim.id) ? { visibility: 'hidden' } : undefined}
        id={claim.status !== 'pending' ? `waiver-result-${claim.id}` : undefined}>
        <RosterClaimItem claim={claim} bidRef={mutationError?.bidId === claim.id ? rejectedBid : undefined}
            cancellingId={changing} waiverMode={currentLeague?.waiver_mode ?? 'rolling'}
            onCancel={() => cancel(claim)}
            onEditBid={async (item, bidAmount) => { if (memberId && leagueId) return mutate(claim, decide(`change the bid for ${item.playerName}`), () => editWaiverBid(item.id, memberId, bidAmount, leagueId), 'bid') }}
            onReorder={(id, direction) => { if (memberId && leagueId) void mutate(claim, decide('move this claim'), () => reorderWaiverClaim(id, memberId, direction, leagueId)) }} />
        {claim.status === 'pending' && scheduledClaimRunAt(claim.processDate, currentLeague?.timezone).getTime() > Date.now() ? <Button title="Edit claim and drop" variant="secondary" style={EDIT_ACTION} aria-label={`Edit claim and drop for ${claim.playerName}`}
            disabled={isSending(changing, claim.id)} onClick={() => router.push({ pathname: '/(modals)/claim-player', params: { playerId: claim.playerId, claimId: claim.id } })} /> : null}
    </div>
    return <>
    <ScrollArea ref={scroll} contentClassName={styles.root}
        contentStyle={status.contentStyle({ paddingInline: padX, paddingBottom: spacing.md })}
        onScroll={event => status.onScroll(scrollMetrics(event.currentTarget))}>
        <Card style={SUMMARY}>
            <div className={styles.summaryRow}>
                <div className={styles.summaryStat}>
                    <span className={styles.label}>{currentLeague?.waiver_mode === 'faab' ? 'Available FAAB' : 'Waiver order'}</span>
                    <span className={styles.hero}>{currentLeague?.waiver_mode === 'faab' ? `$${visible?.state?.faabBalance ?? '—'}` : 'Rolling'}</span>
                </div>
                <div className={styles.priority}>
                    <span className={styles.label}>Priority</span>
                    <span className={styles.score}>#{visible?.priority ?? '—'}</span>
                </div>
            </div>
            <div className={styles.schedule}>
                <span className={styles.body}>Next run {claimProcessDateLabel(null, new Date(), currentLeague?.timezone)}</span>
                {visible?.state ? <span className={styles.meta}>Pickups {visible.state.weeklyAddCount}/{visible.state.weeklyAddLimit ?? '∞'} this week</span> : null}
            </div>
            <Button title="Find a player to claim" icon="add" onClick={onFindPlayer} fullWidth />
        </Card>
        {error ? <Card><span role="alert" className={styles.error}>{error}</span><Button title="Retry" variant="secondary" onClick={retry} /></Card> : null}
        {(loading && !visible) || (awaiting && online && !error) ? <span className={styles.meta}>Loading claims…</span> : null}
        {!visible ? null : visible.claims.length === 0 ? (
            <span className={styles.body} style={{ marginTop: spacing.lg, marginInline: spacing.xs }}>No pending claims or recent results.</span>
        ) : <>
            <Card padding="none" elevated="none" style={SECTION}>
                <SectionBand label={`Pending claims (${pending.length})`} />
                <BeforeTradePlayer.Provider value={clearClaimSuccess}>
                    {pending.length ? pending.map(renderClaim) : <span className={styles.empty}>No pending claims.</span>}
                </BeforeTradePlayer.Provider>
            </Card>
            <Card padding="none" elevated="none" style={SECTION}>
                <SectionBand label="Recent results" />
                <BeforeTradePlayer.Provider value={rememberResult}>
                    {results.length ? results.map(renderClaim) : <span className={styles.empty}>No recent results.</span>}
                </BeforeTradePlayer.Provider>
            </Card>
        </>}
    </ScrollArea>
    <ScreenStatusOverlay>
        {active && !online ? <span className={styles.meta}>Offline. Changes stay pending until you reconnect.</span> : null}
    </ScreenStatusOverlay>
    </>
}
