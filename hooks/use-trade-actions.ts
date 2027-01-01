import { tradeAcceptanceSummary } from '@/components/trades/acceptance-summary'
import { useCallback, useEffect, useRef, useState } from 'react'
import { acceptTrade, getTradeRosterPreview, undoTradeAcceptance, setTradeRosterPlan, setTradeTaxiDestinations, rejectTrade, vetoTrade, withdrawTrade, type Trade, type TradeRosterPlan } from '@/lib/trades'
import { confirmAction, showAlert, showSuccess } from '@/lib/alert'
import { confirmTarget, type Confirmed } from '@/lib/confirmed-action'
import { readScreenView } from '@/lib/cache/screen-cache'
import { screenScope } from '@/lib/cache/screen-scope'
import type { TradesView } from '@/lib/cache/view-types'
import { offerSection } from '@/lib/trade-offers'
import { tradePickContext, tradePickLabel } from '@/lib/trade-pick-label'
import type { TradeVetoMode } from '@/types/app'
import type { LeagueMemberRole } from '@/types/database'
import { getErrorMessage } from '@/lib/shared/errors'
import { isOnline } from '@/lib/lifecycle'
import { useScope } from '@/hooks/use-scope'
import { decide, OFFLINE, type Decision } from '@/lib/decision'
import { useStartsOverOnReturn } from '@/contexts/kept-tab'

function vetoTerms(trade: Trade, memberId: string) {
    const { memberNames } = tradePickContext(trade, memberId)
    return trade.routedItems.map(item => {
        const asset = item.kind === 'player' ? item.playerName
            : item.kind === 'pick' ? tradePickLabel(item, undefined, false) : `$${item.amount} FAAB`
        return `${memberNames[item.toMemberId] ?? 'Unknown team'} gets ${asset} from ${memberNames[item.fromMemberId] ?? 'Unknown team'}`
    }).join('\n')
}

export function useTradeActions({
    memberId,
    leagueId,
    onAction,
    onRosterPlanSaved,
    onAcceptanceUndone,
    beforeAccept,
    onRosterError,
    tradeVetoMode,
    vetoContext,
    enabled = true,
}: {
    memberId: string
    leagueId: string
    onAction: () => void | Promise<unknown>
    beforeAccept?: () => Promise<boolean>
    onRosterError?: (error: unknown) => Promise<boolean>
    onRosterPlanSaved?: (tradeId: string, plan: TradeRosterPlan) => void
    onAcceptanceUndone?: (trade: Trade) => void
    enabled?: boolean
    tradeVetoMode?: TradeVetoMode
    vetoContext?: { accountId: string; role: LeagueMemberRole; openTradeId?: string }
    tradeVetoWindowHours?: number
}) {
    const enabledRef = useRef(enabled)
    enabledRef.current = enabled
    const scope = useScope(leagueId, memberId)
    const mutationInFlight = useRef(false)
    const [busyTradeId, setBusyTradeId] = useState<string | null>(null)
    useStartsOverOnReturn(busyTradeId !== null)

    useEffect(() => {
        mutationInFlight.current = false
        setBusyTradeId(null)
        return () => { mutationInFlight.current = false }
    }, [leagueId, memberId])

    const runTerminalAction = useCallback(async <Id extends string>(
        tradeId: Id,
        operation: (tradeId: Id, memberId: string) => Promise<void | false>,
        fallbackMessage: string,
        options: { confirmed?: Decision; onComplete?: () => void | Promise<unknown>; onError?: (error: unknown) => Promise<boolean> } = {},
    ) => {
        const ticket = scope.ticket()
        const { confirmed } = options
        const refuse = (reason: string) => { confirmed?.stop(reason) }
        if (!memberId || (confirmed ? !confirmed.stands() : !ticket.live())) return
        if (!isOnline()) return refuse(OFFLINE)
        if (mutationInFlight.current) return refuse('Another trade action is still being sent. Try again in a moment.')
        if (ticket.live() && !enabledRef.current) return refuse('This offer was still loading. Check it and try again.')
        const decision = confirmed ?? decide('save your roster choices', ticket.same)
        mutationInFlight.current = true
        setBusyTradeId(tradeId)
        try {
            if (await operation(tradeId, memberId) === false) return
            ticket.commit(() => { void Promise.resolve().then(options.onComplete ?? onAction).catch(() => undefined) })
        } catch (error) {
            const handled = ticket.live() && await options.onError?.(error)
            if (!handled) ticket.commit(() => showAlert('Error', getErrorMessage(error) ?? fallbackMessage)) || decision.fail(error)
        } finally {
            ticket.commit(() => {
                mutationInFlight.current = false
                setBusyTradeId(null)
            })
        }
    }, [scope, memberId, onAction])

    const accept = useCallback(async (trade: Trade) => {
        const { id, version } = trade
        const ticket = scope.ticket()
        if (!enabledRef.current || !ticket.live() || !memberId || !leagueId || mutationInFlight.current) return
        const owned = () => enabledRef.current && ticket.live()
        try {
            if (beforeAccept && !await beforeAccept()) return
        } catch (error) {
            if (owned()) showAlert('Error', getErrorMessage(error))
            return
        }
        if (!owned()) return
        let confirmedPlan: TradeRosterPlan | undefined
        let message = ''
        try {
            const teams = await getTradeRosterPreview(id)
            if (!owned()) return
            const invalid = teams.find((team) => team.memberId === memberId && team.error)
            if (invalid) {
                showAlert('Complete the roster plan', `${invalid.teamName}: ${invalid.error}`)
                return
            }
            const ownPlan = teams.find((team) => team.memberId === memberId)
            if (!ownPlan?.plan) throw new Error('The roster plan did not load. Reopen the trade and try again.')
            confirmedPlan = ownPlan.plan
            message = tradeAcceptanceSummary(trade, teams, memberId)
        } catch (error) {
            if (owned()) showAlert('Could not check roster plans', getErrorMessage(error))
            return
        }
        if (!owned() || mutationInFlight.current) return
        const confirmed = decide('accept the trade', ticket.same)
        return confirmAction('Accept trade?', message,
            () => runTerminalAction(id, (tradeId, ownMemberId) => acceptTrade(tradeId, ownMemberId, version, confirmedPlan), 'Could not accept trade.', { confirmed, onError: onRosterError }), 'Accept', false)
    }, [beforeAccept, scope, leagueId, memberId, onRosterError, runTerminalAction])

    const setTaxiDestination = useCallback((trade: Trade, playerId: string, toTaxi: boolean) => {
        const playerIds = trade.routedItems.flatMap((item) => item.kind === 'player' && item.toMemberId === memberId &&
            (item.playerId === playerId ? toTaxi : item.toTaxi) ? [item.playerId] : [])
        return runTerminalAction(trade.id,
            (tradeId, receiverId) => setTradeTaxiDestinations(tradeId, receiverId, playerIds),
            'Could not save the taxi destination.')
    }, [memberId, runTerminalAction])

    const setRosterPlan = useCallback((trade: Trade, plan: TradeRosterPlan) => {
        let savedPlan = plan
        return runTerminalAction(trade.id, async (tradeId, receiverId) => {
            savedPlan = await setTradeRosterPlan(tradeId, receiverId, plan)
        }, 'Could not save the roster plan.',
        { onComplete: onRosterPlanSaved ? () => onRosterPlanSaved(trade.id, savedPlan) : undefined })
    }, [onRosterPlanSaved, runTerminalAction])

    const offerAccount = vetoContext?.accountId
    const pendingScope = useScope(leagueId, memberId, offerAccount)
    const confirmPending = useCallback(<Action extends 'reject' | 'withdraw'>(
        action: Action,
        tradeId: string,
        send: (id: Confirmed<Action>, member: string) => Promise<void>,
    ) => {
        const ticket = pendingScope.ticket()
        const confirmed = decide(action === 'reject' ? 'reject the trade' : 'withdraw your offer', ticket.same)
        const rejecting = action === 'reject'
        const label = rejecting ? 'Reject' : 'Withdraw'
        const question = rejecting ? 'Are you sure you want to reject this trade?' : 'Are you sure you want to withdraw this offer?'
        confirmTarget(action, tradeId, `${label} Trade`, question, confirmedId => {
            return runTerminalAction(confirmedId, async (id, member) => {
                // The confirmation outlives its row, and the expiry worker may not have changed the status yet.
                const { context, trades } = await readScreenView<TradesView>(screenScope('trades', leagueId, member,
                    { tab: 'offers', offerDecisions: true, offerId: id, limit: 1 }, offerAccount), { force: true })
                if (!confirmed.stands()) return false
                const trade = trades.find(row => row.id === id && row.status === 'pending')
                const section = trade && offerSection(trade, member)
                const proposer = trade?.proposerMemberId === member
                if (context?.memberId !== member || context.leagueId !== leagueId || !trade || !section ||
                    (rejecting ? section !== 'incomingTrades' || (trade.isMultiTeam && proposer) : !proposer)) {
                    showAlert('Offer changed', 'Nothing was sent. This offer is no longer available for that action.')
                    return
                }
                await send(id, member)
            }, `Could not ${action} trade.`, { confirmed })
        }, label)
    }, [leagueId, offerAccount, pendingScope, runTerminalAction])
    const reject = useCallback((tradeId: string) => confirmPending('reject', tradeId, rejectTrade), [confirmPending])
    const withdraw = useCallback((tradeId: string) => confirmPending('withdraw', tradeId, withdrawTrade), [confirmPending])
    const undoAcceptance = useCallback((trade: Trade) => {
        const confirmed = decide('undo your acceptance', scope.ticket().same)
        confirmAction('Undo acceptance', 'Undo your acceptance of this trade? The offer stays open, other teams keep their answers, and you can accept again.',
            () => runTerminalAction(trade.id, (tradeId, ownMemberId) => undoTradeAcceptance(tradeId, ownMemberId, trade.version), 'Could not undo acceptance.', {
                confirmed,
                onComplete: () => {
                    onAcceptanceUndone?.(trade)
                    return onAction()
                },
                onError: async (error) => {
                    showAlert('Error', getErrorMessage(error) ?? 'Could not undo acceptance.')
                    await Promise.resolve().then(onAction).catch(() => undefined)
                    return true
                },
            }), 'Undo acceptance')
    }, [onAcceptanceUndone, onAction, runTerminalAction, scope])
    const vetoScope = useScope(leagueId, memberId, vetoContext, tradeVetoMode, enabled)
    const roleScope = useScope(vetoContext, tradeVetoMode)
    // Offers and Details bind the target ID. The shared decision button supplies the terms actually on screen.
    const veto = useCallback((tradeId: string) => (reviewed: Trade) => {
        if (reviewed.id !== tradeId || !vetoContext || !enabled || !tradeVetoMode || tradeVetoMode === 'disabled') return
        const { role, accountId } = vetoContext
        const isCommissioner = role !== 'manager'
        if (tradeVetoMode === 'commissioner' && !isCommissioner) return
        const ticket = vetoScope.ticket()
        const confirmed = decide(isCommissioner ? 'veto the trade' : 'cast your vote', scope.ticket().same)
        const reviewedAs = roleScope.ticket()
        const stands = () => confirmed.stands() && (reviewedAs.same() || confirmed.stop('Your role in the league changed. Check the trade and try again.'))
        const confirm = (confirmedId: Confirmed<'veto'>) => {
            if (!stands()) return
            return runTerminalAction(confirmedId, async () => {
                // A promotion can turn the same POST into a final veto without the open screen hearing about it.
                const { context, trades } = await readScreenView<TradesView>(screenScope('trades', leagueId, memberId,
                    { tab: 'offers', offerDecisions: true, offerId: tradeId, limit: 1 }, accountId), { force: true })
                if (!stands()) return false
                const trade = trades.find(row => row.id === tradeId)
                if (context?.memberId !== memberId || context.leagueId !== leagueId || context.member?.role !== role ||
                    context.league?.trade_veto_mode !== tradeVetoMode || !trade ||
                    offerSection(trade, memberId, { tradeVetoMode, isCommissioner }) !== 'vetoableTrades') {
                    showAlert('Trade decision changed', 'Nothing was sent. Review the latest offer and your role.')
                    return
                }
                await vetoTrade(confirmedId, memberId)
                if (ticket.live()) showSuccess('Done', isCommissioner ? 'Trade vetoed.' : 'Vote recorded.')
            }, isCommissioner ? 'Could not veto trade.' : 'Could not cast vote.', { confirmed })
        }
        const terms = vetoTerms(reviewed, memberId)
        if (isCommissioner) {
            const title = role === 'co_commissioner' ? 'co-commissioner' : 'commissioner'
            confirmTarget('veto', tradeId, 'Veto this trade now?', `Your veto as ${title} ends this trade immediately. It is not a vote and cannot be undone.\n\n${terms}`, confirm, 'Veto now')
        } else {
            confirmTarget('veto', tradeId, 'Vote to veto this trade?', `Your vote counts toward the league’s veto threshold. Reaching it ends the trade permanently.\n\n${terms}`, confirm, 'Cast vote')
        }
    }, [enabled, leagueId, memberId, runTerminalAction, tradeVetoMode, vetoContext, vetoScope, roleScope, scope])

    return {
        accept,
        setTaxiDestination,
        setRosterPlan,
        busyTradeId,
        reject,
        undoAcceptance,
        veto,
        withdraw,
    }
}
