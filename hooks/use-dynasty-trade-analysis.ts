import { apiReadPost } from '@/lib/shared/api'
import { sessionOwner } from '@/lib/session-cache-registry'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { DynastyTradeAnalysis } from '@pancake/core'
import { dynastyAnalyzerRouteSignature, dynastyScoringSignature } from '@/lib/dynasty-decisions'
import { type TradeEstimateQuote, type TradeRevaluation } from '@/lib/trade-estimates'
import type { TradeParticipantView } from '@/lib/trade-ui-model'
import type { Json } from '@/types/database'
import type { MultiTeamTradeItemPayload, TradePickItem } from '@/lib/trades'
import { tradeAnalysisPickLabel } from '@/lib/trade-pick-label'
import { useOnlineStatus } from '@/hooks/use-online-status'
import { usePanelActivity } from '@/contexts/panel-activity'
import { deferLeagueRefresh, leaguePickSlotsChanged, listenForLeagueChanges } from '@/lib/league-changes'

type Input = {
    enabled: boolean
    debounceMs?: number
    /** The screen opened with these terms, so the first request does not wait for the editing to pause. */
    openedWithTerms?: boolean
    leagueId: string
    memberId: string
    tradeId?: string
    scoringSettings: Json | null | undefined
    teams: number
    faabBudget: number
    participants: TradeParticipantView[]
    historicalPicks?: TradePickItem[]
    items: MultiTeamTradeItemPayload[]
}

export function useDynastyTradeAnalysis(input: Input): {
    analysis: DynastyTradeAnalysis | null
    quote: TradeEstimateQuote | null
    seasonYear: number | null
    calculatedAt: string | null
    loading: boolean
    error: string | null
    retry: () => void
} {
    const [result, setResult] = useState<{ scope: string; value: TradeEstimateQuote | TradeRevaluation | null; error: string | null } | null>(null)
    const [refresh, setRefresh] = useState(0)
    const sequence = useRef(0)
    const retry = useCallback(() => {
        sequence.current++
        setResult(null)
        setRefresh(value => value + 1)
    }, [])
    const online = useOnlineStatus()
    const visible = usePanelActivity()
    const active = input.enabled && online && visible && Boolean(input.leagueId && input.memberId && (input.tradeId || input.items.length))
    const scope = `${active}:${input.leagueId}:${input.memberId}:${input.tradeId ?? ''}:${dynastyAnalyzerRouteSignature(input.items)}:${dynastyScoringSignature(input.scoringSettings)}:${input.teams}:${input.faabBudget}`
    const currentScope = useRef(scope)
    currentScope.current = scope
    const itemsRef = useRef(input.items)
    itemsRef.current = input.items
    // A participant's pick carries today's slot, read by ID when it can no longer be sent; the saved trade's copy only
    // fills in a pick until that read arrives.
    const picks = new Map([...(input.historicalPicks ?? []), ...input.participants.flatMap(participant => [...participant.picks, ...participant.unavailablePicks ?? []])]
        .map(pick => [pick.pickId, pick]))
    const pickLabels = [...picks.values()].map(pick => `${pick.pickId} ${tradeAnalysisPickLabel(pick)}`).join('\n')
    const debounceMs = input.debounceMs ?? 0
    const firstAtOnce = useRef(input.openedWithTerms)

    useEffect(() => {
        if (!active) return
        const refresh = deferLeagueRefresh(() => setRefresh(value => value + 1))
        let registering = true
        const stop = listenForLeagueChanges(input.leagueId, change => {
            if (!registering && (['catchup', 'roster', 'inventory', 'resources'].includes(change.topic) || leaguePickSlotsChanged(change))) {
                sequence.current++
                setResult(null)
                refresh.trigger()
            }
        })
        registering = false
        return () => { stop(); refresh.cancel() }
    }, [active, input.leagueId])

    useEffect(() => {
        const request = ++sequence.current
        if (!active) return
        let cancelled = false
        const timer = setTimeout(() => {
            firstAtOnce.current = false
            const body = { leagueId: input.leagueId, memberId: input.memberId }
            const requested = (input.tradeId
                ? apiReadPost<{ revaluation: TradeRevaluation }>(`/trades/${input.tradeId}/revalue`, body, { expectedUserId: sessionOwner() ?? undefined }).then(response => response.revaluation)
                : apiReadPost<{ quote: TradeEstimateQuote }>('/trades/estimate', { ...body, items: itemsRef.current }, { expectedUserId: sessionOwner() ?? undefined }).then(response => response.quote)
            ).then(value => {
                if (!value) throw new Error('Trade estimate unavailable. Try again after the next update.')
                if (Date.parse(value.expiresAt) <= Date.now()) throw new Error('Trade estimate expired. Try again.')
                return value
            })
            void requested.then(value => {
                if (cancelled || sequence.current !== request || currentScope.current !== scope) return
                setResult({ scope, value, error: null })
            }).catch(error => {
                if (cancelled || sequence.current !== request || currentScope.current !== scope) return
                setResult({ scope, value: null, error: error instanceof Error ? error.message : 'Trade estimate unavailable.' })
            })
        }, firstAtOnce.current ? 0 : debounceMs)
        return () => {
            cancelled = true
            clearTimeout(timer)
        }
    }, [active, debounceMs, input.memberId, input.tradeId, input.leagueId, scope, refresh])

    useEffect(() => {
        if (!active || result?.scope !== scope || !result.value) return
        const remaining = Date.parse(result.value.expiresAt) - Date.now()
        if (!Number.isFinite(remaining)) return
        const timer = setTimeout(retry, Math.max(1, remaining))
        return () => clearTimeout(timer)
    }, [active, result, scope, retry])

    const shown = active && result?.scope === scope ? result : null
    // Pick labels follow the newest pick data on each render, not the quote's arrival, so a daily slot refresh or a new
    // draft order relabels an analysis whose terms are unchanged. The analysis stays the same object until a label
    // changes, because screens hold and save it by identity.
    const valued = shown?.value?.analysis ?? null
    const labelled = useRef<{ valued: DynastyTradeAnalysis | null; pickLabels: string; analysis: DynastyTradeAnalysis | null }>({ valued: null, pickLabels: '', analysis: null })
    if (labelled.current.valued !== valued || labelled.current.pickLabels !== pickLabels) labelled.current = { valued, pickLabels, analysis: valued && { ...valued, assets: valued.assets.map(asset => {
        const pick = asset.kind === 'pick' ? picks.get(asset.assetId) : undefined
        return pick ? { ...asset, round: pick.round, seasonYear: pick.seasonYear, originalTeamName: pick.originalTeamName,
            projectedSlot: pick.projectedSlot, draftSlot: pick.draftSlot, label: tradeAnalysisPickLabel(pick) } : asset
    }) } }
    return {
        analysis: labelled.current.analysis,
        quote: !input.tradeId && shown?.value && 'id' in shown.value ? shown.value : null,
        seasonYear: shown?.value?.seasonYear ?? null,
        calculatedAt: shown?.value?.createdAt ?? null,
        loading: active && !shown,
        error: shown?.error ?? null,
        retry,
    }
}
