import { isOnline } from '@/lib/lifecycle'
import { useIsFocused } from '@/lib/navigation'
import { useScope, type Scope, type ScopeTicket } from '@/hooks/use-scope'
import { useTradeWindow } from '@/hooks/use-trade-window'
import { tradeRosterPlanKey } from '@/lib/trade-roster-preview'
import { BeforeTradePlayer } from '@/hooks/use-trade-player-return'
import { useContext, useEffect, useMemo, useRef, useState } from 'react'
import { ModalLayer } from '@/components/ui/ModalLayer'
import { getRosterStatsMaps, type RosterStatsMaps } from '@/lib/roster-stats'
import { getRoster, type RosterPlayer } from '@/lib/roster'
import { acceptTrade, setTradeRosterPlan, type Trade, type TradeRosterPlan, type TradeRosterPreview } from '@/lib/trades'
import { prefillTradeRosterPlan } from '@/lib/trade-composer'
import { previewTradeLegality } from '@/lib/trade-legality'
import { isTradeRosterLegal } from '@/lib/trade-legality-step'
import { getErrorMessage } from '@/lib/shared/errors'
import { showSuccess } from '@/lib/alert'
import { decide } from '@/lib/decision'
import { TradeLegalityScreen } from './TradeLegalityScreen'
import { useLeagueContext } from '@/contexts/league-context'
import { rosterLimits } from '@/lib/roster-capacity'
import styles from './PendingTradeRosterPlan.module.css'

const emptyRoster: RosterPlayer[] = []

export function PendingTradeRosterPlan({ trade, memberId, disabled, onCancel, onConfirmed, initial }: {
    initial?: { plan: TradeRosterPlan; scrollTop: number }
    trade: Trade
    memberId: string
    disabled?: boolean
    onCancel: () => void
    onConfirmed: () => void
}) {
    const focused = useIsFocused()
    const remember = useContext(BeforeTradePlayer)
    const scrollPosition = useRef(initial?.scrollTop ?? 0)
    const { currentLeague } = useLeagueContext()
    const leagueId = currentLeague?.id
    const limits = rosterLimits(currentLeague)
    // Only the last response changes the trade from pending to accepted.
    const finalResponse = trade.status === 'pending' && !trade.participants.some(other =>
        other.memberId !== memberId && other.acceptedAt == null)
    const { tradingClosed } = useTradeWindow(currentLeague, focused && finalResponse ? memberId : undefined)
    const sendBlock = disabled ? 'snapshot' : finalResponse && tradingClosed ? 'closed' : undefined
    const tradeKey = tradeRosterPlanKey(trade)
    const owner = JSON.stringify([leagueId, memberId, tradeKey])
    const [draft, setDraft] = useState(() => initial && { owner, plan: initial.plan })
    const plan = draft?.owner === owner ? draft.plan : prefillTradeRosterPlan(trade, memberId)
    // Ties submission callbacks to this mounted review visit while allowing same-offer refreshes to confirm.
    const scope = useScope(leagueId, memberId, trade.id, focused)
    const onConfirmedRef = useRef(onConfirmed)
    onConfirmedRef.current = onConfirmed
    const [result, setResult] = useState<{ owner: string; scope: Scope; teams: TradeRosterPreview[] }>()
    const preview = result?.owner === owner ? result.teams : []
    const [rosterResult, setRosterResult] = useState<{ scope: Scope; rows?: RosterPlayer[]; error?: string }>()
    const [stats, setStats] = useState<RosterStatsMaps>()
    const [previewError, setPreviewError] = useState<{ scope: Scope; message: string }>()
    const [submitError, setSubmitError] = useState<{ owner: string; message: string } | null>(null)
    const [attempt, setAttempt] = useState(0)
    const [rosterAttempt, setRosterAttempt] = useState(0)
    const activeSubmit = useRef<ScopeTicket | null>(null)
    const [savingTicket, setSavingTicket] = useState<ScopeTicket | null>(null)
    const saving = Boolean(savingTicket?.live())
    const serializedPlan = JSON.stringify(plan)
    const rosterScope = useScope(owner, rosterAttempt)
    const previewScope = useScope(owner, serializedPlan, attempt)
    const currentRoster = rosterResult?.scope === rosterScope ? rosterResult : undefined
    const roster = currentRoster?.rows ?? emptyRoster
    const incoming = useMemo(() => trade.routedItems.filter(item => item.toMemberId === memberId), [trade, memberId])
    const statIds = useMemo(() => [...roster.map(row => row.players.id), ...incoming.flatMap(item => item.kind === 'player' ? [item.playerId] : [])], [incoming, roster])
    const statsScope = useScope(leagueId, statIds)
    useEffect(() => {
        if (!leagueId) return
        const ticket = rosterScope.latest()
        void getRoster(memberId, leagueId).then(rows => ticket.commit(() => setRosterResult({ scope: rosterScope, rows })))
            .catch(cause => ticket.commit(() => setRosterResult({ scope: rosterScope, error: getErrorMessage(cause) || 'Could not load your roster.' })))
    }, [leagueId, memberId, rosterScope])
    useEffect(() => {
        if (!leagueId) return
        const ticket = previewScope.latest()
        const timer = setTimeout(() => {
            void previewTradeLegality({ leagueId, tradeId: trade.id, plans: { [memberId]: JSON.parse(serializedPlan) } }).then(teams => {
                ticket.commit(() => setResult({ owner, scope: previewScope, teams }))
            }).catch(cause => ticket.commit(() => setPreviewError({ scope: previewScope, message: getErrorMessage(cause) })))
        }, 150)
        return () => { previewScope.supersede(); clearTimeout(timer) }
    }, [leagueId, memberId, serializedPlan, trade.id, owner, previewScope])
    useEffect(() => {
        if (!leagueId) return
        const ticket = statsScope.latest()
        void getRosterStatsMaps(statIds, leagueId).then(value => ticket.commit(() => setStats(value)))
            .catch(() => ticket.commit(() => setStats(undefined)))
    }, [leagueId, statIds, statsScope])
    const offered = new Set(trade.routedItems.flatMap(item => item.kind === 'player' ? [item.playerId] : []))
    // A legal preview can include drops saved before Undo, even when the editor has no row for them.
    const editable = roster.filter(row => !offered.has(row.players.id))
    const names = new Map(editable.map(({ players }) => [players.id, players.display_name.trim()]))
    const drops = plan.dropPlayerIds.map(id => names.get(id))
    const missingChoice = drops.some(name => !name)
        || plan.rosterMoves?.some(move => !names.get(move.playerId))
        || [...plan.irPlayerIds, ...plan.taxiPlayerIds].some(id => !incoming.some(item =>
            item.kind === 'player' && item.playerId === id && item.playerName.trim()))
    const rosterError = currentRoster?.error ?? (currentRoster?.rows && missingChoice ? 'A player in your plan is missing from the roster.' : null)
    const error = rosterError ?? (submitError?.owner === owner ? submitError.message : null)
        ?? (previewError?.scope === previewScope ? previewError.message : null)
    const loading = !currentRoster?.rows || missingChoice || result?.scope !== previewScope
    const retry = () => {
        if (rosterError) setRosterAttempt(value => value + 1)
        setSubmitError(null)
        setAttempt(value => value + 1)
    }
    const own = preview.find(team => team.memberId === memberId)
    const legal = isTradeRosterLegal(own)
    const close = () => { scope.supersede(); onCancel() }
    const confirm = async () => {
        if (sendBlock || !isOnline() || saving || activeSubmit.current?.live() || loading || error || !legal || !leagueId) return
        const ticket = scope.latest()
        if (!ticket.live()) return
        const recheck = previewScope.latest()
        const decision = decide(trade.status === 'accepted' ? 'save your roster plan' : 'accept the trade')
        activeSubmit.current = ticket
        setSavingTicket(ticket)
        try {
            if (trade.status === 'accepted') await setTradeRosterPlan(trade.id, memberId, plan)
            else await acceptTrade(trade.id, memberId, trade.version, plan)
            ticket.commit(() => {
                // Saving a fix closes the offer and moves its row, so nothing nearby shows that it worked.
                if (trade.status === 'accepted') showSuccess('Done', 'Roster plan saved.')
                onConfirmedRef.current()
            })
        } catch (cause) {
            if (!ticket.live()) { decision.fail(cause); return }
            ticket.commit(() => setSubmitError({ owner, message: getErrorMessage(cause) }))
            const teams = await previewTradeLegality({ leagueId, tradeId: trade.id, plans: { [memberId]: plan } }).catch(() => null)
            if (teams && recheck.live()) ticket.commit(() => setResult({ owner, scope: previewScope, teams }))
        } finally {
            if (activeSubmit.current === ticket) activeSubmit.current = null
            ticket.commit(() => setSavingTicket(current => current === ticket ? null : current))
        }
    }
    return <ModalLayer visible={focused} animationType="slide" onRequestClose={close}>
        <div className={styles.root}>
            <BeforeTradePlayer.Provider value={() => remember({ acceptance: saving ? undefined : {
                tradeKey, plan, scrollTop: scrollPosition.current,
            } })}>
            <TradeLegalityScreen scrollPosition={scrollPosition} trade={trade} memberId={memberId} teams={preview} loading={loading} saving={saving}
                sendBlock={sendBlock} error={error} onRetry={retry} onClose={close} onSubmit={confirm} mode="accept"
                value={drops.length > 0 && !missingChoice ? <span className={styles.drops}>Drop {drops.join(', ')} at completion</span> : null}
                editor={{ incoming, avgMap: stats?.avgMap, avgStatsMap: stats?.avgStatsMap, roster: editable, value: plan, onChange: next => { setSubmitError(null); setDraft({ owner, plan: next }) },
                    allowIR: limits ? limits.irSlots > 0 : false, allowTaxi: limits ? limits.taxiSlots > 0 : false,
                    unavailableMoves: own?.unavailableMoves, unavailableDestinations: own?.unavailableDestinations }} />
            </BeforeTradePlayer.Provider>
        </div>
    </ModalLayer>
}
