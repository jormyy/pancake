import { isOnline } from '@/lib/lifecycle'
import { useIsFocused } from '@/lib/navigation'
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
import { TradeLegalityScreen } from './TradeLegalityScreen'
import { useLeagueContext } from '@/contexts/league-context'
import { rosterLimits } from '@/lib/roster-capacity'
import styles from './PendingTradeRosterPlan.module.css'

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
    const [plan, setPlan] = useState<TradeRosterPlan>(() => initial?.plan ?? prefillTradeRosterPlan(trade, memberId))
    const owner = JSON.stringify([leagueId, memberId, trade.id])
    const [result, setResult] = useState<{ owner: string; key: string; teams: TradeRosterPreview[] } | null>(null)
    const preview = result?.owner === owner ? result.teams : []
    const [roster, setRoster] = useState<RosterPlayer[]>([])
    const [stats, setStats] = useState<RosterStatsMaps>()
    const [previewError, setPreviewError] = useState<string | null>(null)
    const [submitError, setSubmitError] = useState<string | null>(null)
    const error = submitError ?? previewError
    const [attempt, setAttempt] = useState(0)
    const [saving, setSaving] = useState(false)
    const serializedPlan = JSON.stringify(plan)
    const requestKey = JSON.stringify([tradeRosterPlanKey(trade), serializedPlan])
    const loading = result?.owner !== owner || result.key !== requestKey
    useEffect(() => {
        if (!leagueId) return
        let cancelled = false
        void getRoster(memberId, leagueId).then(rows => { if (!cancelled) setRoster(rows) })
            .catch(error => { if (!cancelled) setPreviewError(getErrorMessage(error)) })
        return () => { cancelled = true }
    }, [leagueId, memberId])
    useEffect(() => {
        if (!leagueId) return
        let cancelled = false
        const timer = setTimeout(() => {
            void previewTradeLegality({ leagueId, tradeId: trade.id, plans: { [memberId]: JSON.parse(serializedPlan) } }).then(teams => {
                if (!cancelled) { setResult({ owner, key: requestKey, teams }); setPreviewError(null) }
            }).catch(error => { if (!cancelled) setPreviewError(getErrorMessage(error)) })
        }, 150)
        return () => { cancelled = true; clearTimeout(timer) }
    }, [leagueId, memberId, serializedPlan, trade.id, attempt, owner, requestKey])
    const incoming = useMemo(() => trade.routedItems.filter(item => item.toMemberId === memberId), [trade, memberId])
    useEffect(() => {
        if (!leagueId) return
        let cancelled = false
        const ids = [...roster.map(row => row.players.id), ...incoming.flatMap(item => item.kind === 'player' ? [item.playerId] : [])]
        void getRosterStatsMaps(ids, leagueId).then(value => { if (!cancelled) setStats(value) })
            .catch(() => { if (!cancelled) setStats(undefined) })
        return () => { cancelled = true }
    }, [incoming, leagueId, roster])
    const offered = new Set(trade.routedItems.flatMap(item => item.kind === 'player' ? [item.playerId] : []))
    const own = preview.find(team => team.memberId === memberId)
    const legal = isTradeRosterLegal(own)
    const confirm = async () => {
        if (sendBlock || !isOnline() || saving || loading || error || !legal || !leagueId) return
        setSaving(true)
        try {
            if (trade.status === 'accepted') await setTradeRosterPlan(trade.id, memberId, plan)
            else await acceptTrade(trade.id, memberId, plan)
            onConfirmed()
        } catch (error) {
            setSubmitError(getErrorMessage(error))
            const teams = await previewTradeLegality({ leagueId, tradeId: trade.id, plans: { [memberId]: plan } }).catch(() => null)
            if (teams) setResult({ owner, key: requestKey, teams })
        } finally { setSaving(false) }
    }
    return <ModalLayer visible={focused} animationType="slide" onRequestClose={onCancel}>
        <div className={styles.root}>
            <BeforeTradePlayer.Provider value={() => remember({ acceptance: saving ? undefined : {
                tradeKey: tradeRosterPlanKey(trade), plan, scrollTop: scrollPosition.current,
            } })}>
            <TradeLegalityScreen scrollPosition={scrollPosition} trade={trade} memberId={memberId} teams={preview} loading={loading} saving={saving}
                sendBlock={sendBlock} error={error} onRetry={() => { setSubmitError(null); setAttempt(value => value + 1) }} onClose={onCancel} onSubmit={confirm} mode="accept"
                editor={{ incoming, avgMap: stats?.avgMap, avgStatsMap: stats?.avgStatsMap, roster: roster.filter(row => !offered.has(row.players.id)), value: plan, onChange: next => { setSubmitError(null); setPlan(next) },
                    allowIR: limits ? limits.irSlots > 0 : false, allowTaxi: limits ? limits.taxiSlots > 0 : false,
                    unavailableMoves: own?.unavailableMoves, unavailableDestinations: own?.unavailableDestinations }} />
            </BeforeTradePlayer.Provider>
        </div>
    </ModalLayer>
}
