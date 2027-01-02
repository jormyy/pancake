import { holdPwaUpdate } from '@/lib/pwa-update-guard'
import { DeferredContent } from '@/components/ui/DeferredContent'
import { useDraftActivity as useModalActivity } from '@/components/league/draft-room/useDraftActivity'
import { previewTradeLegality } from '@/lib/trade-legality'
import { getRoster, type RosterPlayer } from '@/lib/roster'
import { TradeLegalityScreen } from '@/components/trades/TradeLegalityScreen'
import { tradeDraft } from '@/lib/trade-draft'
import { isTradeRosterLegal } from '@/lib/trade-legality-step'
import { invalidateSeasonCache } from '@/lib/shared/season'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useLocation } from 'react-router'
import { useLocalSearchParams, useRouter } from '@/lib/navigation'

import { MAX_TRADE_ITEMS, MAX_TRADE_PARTICIPANTS } from '@pancake/core'
import { EmptyState } from '@/components/EmptyState'
import { ErrorBanner } from '@/components/ui'
import { MultiTeamTradeBuilder } from '@/components/trades/MultiTeamTradeBuilder'
import { TradeAnalysisSummary } from '@/components/trades/TradeAnalysisSummary'
import { ChangedOffer } from '@/components/trades/ChangedOffer'
import { TradePartnersCard } from '@/components/trades/TradePartnersCard'
import { ProposalPlan, TradeValueCard } from '@/components/trades/TradeValueCard'
import { TradeRouteOverview } from '@/components/trades/TradeCard'
import { ScrollArea } from '@/components/ui/ScrollArea'
import styles from './propose-trade.module.css'
import { PageHeader, usePageMetrics } from '@/components/ui/Page'
import { useLeagueContext } from '@/contexts/league-context'
import { useAuth } from '@/hooks/use-auth'
import { useScope } from '@/hooks/use-scope'
import { useSending } from '@/hooks/use-sending'
import { useSourceOffer } from '@/hooks/use-source-offer'
import { useTradeWindow } from '@/hooks/use-trade-window'
import { useMultiTeamTradeComposer } from '@/hooks/use-multi-team-trade-composer'
import { readPersistentCache, writePersistentCache } from '@/lib/persistent-cache'
import { useDynastyTradeAnalysis } from '@/hooks/use-dynasty-trade-analysis'
import { BeforeTradePlayer, ReturningPicker, useTradePlayerReturn } from '@/hooks/use-trade-player-return'
import { useScrollAnchor } from '@/hooks/use-scroll-anchor'
import { isMultiTeamTradeSubmittable } from '@/lib/multi-team-trade-state'
import type { TradeComposerMember } from '@/lib/trade-ui-model'
import { confirmAction, showAlert } from '@/lib/alert'
import { decide, type Decision } from '@/lib/decision'
import { isSending, type Write } from '@/lib/sending'
import { getErrorMessage, NotSentError, wasRefused } from '@/lib/shared/errors'
import { getLeagueMembers } from '@/lib/league'
import { checkRosterPick } from '@/lib/roster-pick-request'
import { rosterLimits } from '@/lib/roster-capacity'
import {
    buildTradeComposerPayload,
    buildTwoTeamTradeComposerPayload,
    getTradeComposerMode,
    prefillTradeComposerFromTrade,
    prefillTradeRosterPlan,
    submitMultiTeamTradeComposer,
    submitTradeComposer,
    tradeComposerSuccessCopy,
    tradeComposerTitle,
    validateTradeExpirationDays,
    validateTradeNotes,
} from '@/lib/trade-composer'
import {
    counterMultiTeamTrade,
    counterTrade,
    editMultiTeamTrade,
    editTrade,
    getCurrentSeasonId,
    getTradeById,
    type TradeRosterPlan,
    type TradeRosterPreview,
    proposeMultiTeamTrade,
    proposeTrade,
} from '@/lib/trades'
import { takeTradeAnalyzerDraft } from '@/lib/trade-analyzer-session'
import { type TradePicker, clearTradeComposerDraft, readTradeComposerDraft, saveTradeComposerDraft, tradeVisitKey } from '@/lib/trade-composer-draft'
import { useGoBack } from '@/components/ui/useGoBack'

function PageFrame({ children }: { children: ReactNode }) {
    return <div className={styles.container}>{children}</div>
}

// The region drops DeferredContent's minimum height so the scroller can shrink.
const SCROLL_REGION = { flex: 1, minHeight: 0 }
// The scroller fills the region from a zero basis.
const FILL = { flex: 1 }

/** An offer that may have been sent. A later try of it keeps its request id, and brings its own decision and gate. */
type Attempt = { ownerIdentity: string; intent: string; send: (decision: Decision, write: Write) => Promise<void> }

export default function ProposeTradeScreen() {
    const recoveryReady = useRef(false)
    useEffect(() => holdPwaUpdate('trade editor', () => recoveryReady.current), [])
    const { user } = useAuth()
    const { current, currentLeague, online } = useLeagueContext()
    const limits = rosterLimits(currentLeague)
    const { padX } = usePageMetrics()
    const params = useLocalSearchParams<{
        recipientMemberId?: string
        editTradeId?: string
        counterTradeId?: string
        requestPlayerId?: string
        requestPickId?: string
        rosterVisit?: string
        analyzerDraftId?: string
    }>()
    const back = useGoBack('/trades')
    const router = useRouter()
    const location = useLocation()
    const entry = tradeVisitKey(location)
    const returning = entry !== location.key
    const routeVisit = params.rosterVisit ? `roster:${params.rosterVisit}` : entry + location.search
    const [visit] = useState(routeVisit)
    const myMemberId = current?.id ?? ''
    const leagueId = currentLeague?.id ?? ''
    const [members, setMembers] = useState<TradeComposerMember[]>([])
    const [selectedRecipientId, setSelectedRecipientId] = useState<string | null>(params.recipientMemberId ?? null)
    const [sourceMultiTeam, setSourceMultiTeam] = useState(false)
    const [notes, setNotes] = useState('')
    const [expirationDays, setExpirationDays] = useState('3')
    const [loading, setLoading] = useState(true)
    const [membersError, setMembersError] = useState<string | null>(null)
    const [rosterPlanDraft, setRosterPlan] = useState<TradeRosterPlan>({ taxiPlayerIds: [], irPlayerIds: [], dropPlayerIds: [] })
    const [fullRoster, setFullRoster] = useState<{ owner: string; rows: RosterPlayer[] } | null>(null)
    const [otherPlans, setOtherPlans] = useState<Record<string, TradeRosterPlan>>({})
    const [{ teams: checkedTeams, input: previewInput }, setRosterPreviews] = useState<{ teams: TradeRosterPreview[]; input: string }>({ teams: [], input: '' })
    const [legalityAttempt, setLegalityAttempt] = useState(0)
    const [legalityError, setLegalityError] = useState<string | null>(null)
    const [sentTarget, setSentTarget] = useState<string | null>(null)
    const [reviewing, setReviewing] = useState(false)
    const reviewingRef = useRef(reviewing)
    reviewingRef.current = reviewing
    const [valueDetailsOpen, setValueDetailsOpen] = useState(false)
    const { scrollRef, leadRef, scroller, restore } = useScrollAnchor()
    const ownerIdentity = user?.id && myMemberId && leagueId ? `${user.id}:${leagueId}:${myMemberId}` : null
    const { view, remember } = useTradePlayerReturn(JSON.stringify([ownerIdentity, visit]))
    const [picker, setPicker] = useState<TradePicker>()
    const reviewTop = useRef(0)
    const pendingTop = useRef(0)
    const contextCacheKey = ownerIdentity ? `pancake:trade-editor-context:v1:${ownerIdentity}` : null
    const { canRead, capture, isCurrent, canAct, markReady, blockActions, epoch, ready } = useModalActivity(ownerIdentity)
    const [draftSeason, setDraftSeason] = useState<{ owner: string; id: string | null; failed?: boolean } | null>(null)
    const [membersAttempt, setMembersAttempt] = useState(0)
    const seasonError = draftSeason?.owner === ownerIdentity && Boolean(draftSeason?.failed)
    const draftSeasonId = draftSeason?.owner === ownerIdentity ? draftSeason.id : null
    useEffect(() => {
        let disposed = false
        recoveryReady.current = false
        if (online && ownerIdentity && leagueId) void getCurrentSeasonId(leagueId).catch(() => null).then(id => {
            // A failed check keeps the last verified season, so a sent offer whose reply was lost still retries as the same request.
            if (!disposed) setDraftSeason(last => id ? { owner: ownerIdentity, id }
                : { owner: ownerIdentity, id: last?.owner === ownerIdentity ? last.id : null, failed: true })
        })
        return () => { disposed = true }
    }, [ownerIdentity, leagueId, online, membersAttempt])
    const formOwnerRef = useRef(ownerIdentity)
    const tradePrefillKey = useRef<string | null>(null)
    const activeOwnerRef = useRef(ownerIdentity)
    activeOwnerRef.current = ownerIdentity
    const mountedRef = useRef(false)
    const submissionRef = useRef<{ ownerIdentity: string; token: symbol } | null>(null)
    const askingToLeave = useRef(false)
    const retainedAttemptRef = useRef<Attempt | null>(null)
    const routePrefillKeyRef = useRef<string | null>(null)
    const analyzerDraftKeyRef = useRef<string | null>(null)
    const membersRequestRef = useRef(0)

    const draftOwnerRef = useRef<string | null>(null)
    const restoredSeasonRef = useRef<string | null>(null)
    const [draftReady, setDraftReady] = useState(false)
    const [prefillSettledKey, setPrefillSettledKey] = useState<string | null>(null)
    const { mode, editTradeId, counterTradeId, sourceTradeId } = getTradeComposerMode(params)
    const canEditPartners = mode === 'propose'
    const { closed: sourceClosed, replacedBy, check: checkSource } = useSourceOffer({ tradeId: sourceTradeId, leagueId, owner: ownerIdentity, online })
    const [refusedRequest, setRefusedRequest] = useState<{ memberId: string; kind: 'player' | 'pick' } | null>(null)
    const faabEnabled = currentLeague?.waiver_mode === 'faab'
    // The offer being answered names the other teams, so waiting for it reads every team once instead of this one twice.
    const prefillReady = !sourceTradeId || restoredSeasonRef.current || prefillSettledKey === `${ownerIdentity}:${sourceTradeId}`
    const composer = useMultiTeamTradeComposer({
        enabled: ready && Boolean(myMemberId && leagueId && prefillReady),
        myMemberId,
        leagueId,
        myTeamName: current?.team_name ?? 'Your team',
        members,
        faabEnabled,
        allowInactiveTrades: currentLeague?.allow_inactive_trades,
        recipientMemberId: selectedRecipientId ?? undefined,
    })
    const {
        loadedParticipantKey,
        buildMultiTeamItems,
        participantIds,
        participantViews,
        prefillFromTrade,
        prefillFromItems,
        selectParticipantAsset,
        setParticipantIds,
    } = composer
    const multiTeamMode = (!canEditPartners && sourceMultiTeam) || participantIds.length > 2
    const partnerIds = useMemo(() => multiTeamMode
        ? participantIds.filter((memberId) => memberId !== myMemberId)
        : selectedRecipientId ? [selectedRecipientId] : [], [multiTeamMode, myMemberId, participantIds, selectedRecipientId])

    useEffect(() => {
        mountedRef.current = true
        return () => { mountedRef.current = false }
    }, [])

    const ownsOwner = useCallback((capturedOwner: string | null) => (
        mountedRef.current && capturedOwner !== null && activeOwnerRef.current === capturedOwner
    ), [])

    useEffect(() => {
        if (formOwnerRef.current !== ownerIdentity) {
            formOwnerRef.current = ownerIdentity
            setNotes('')
            setExpirationDays('3')
            setRosterPlan({ taxiPlayerIds: [], irPlayerIds: [], dropPlayerIds: [] })
            setSourceMultiTeam(false)
            setRefusedRequest(null)
            setValueDetailsOpen(false)
            setPicker(undefined)
            pendingTop.current = 0
            setMembers([])
            setMembersError(null)
            restoredSeasonRef.current = null
        }
        submissionRef.current = null
        retainedAttemptRef.current = null
        setSentTarget(null)
        setReviewing(false)
    }, [ownerIdentity])

    const loadMembers = useCallback(async () => {
        const requestId = ++membersRequestRef.current
        if (!leagueId) {
            setMembers([])
            setMembersError(null)
            setLoading(false)
            return
        }
        if (!canRead()) {
            if (!online && contextCacheKey && ownerIdentity) {
                const saved = readPersistentCache<{ members: TradeComposerMember[]; seasonId: string }>(contextCacheKey)
                setMembers(saved?.members ?? [])
                setMembersError(saved ? null : 'Offline. Open this trade editor online first.')
                if (saved) setDraftSeason({ owner: ownerIdentity, id: saved.seasonId })
                setLoading(false)
            }
            return
        }
        const generation = capture()
        blockActions()
        setLoading(true)
        setMembersError(null)
        try {
            const all = await getLeagueMembers(leagueId)
            if (membersRequestRef.current !== requestId || !isCurrent(generation)) return
            if (!all.some(member => member.id === myMemberId && member.user_id === user?.id)) {
                setMembersError('You no longer belong to this league.')
                return
            }
            markReady(generation)
            setMembers(all.filter((member) => member.id !== myMemberId))
        } catch (error) {
            if (membersRequestRef.current !== requestId || !isCurrent(generation)) return
            setMembersError(getErrorMessage(error) ?? 'Could not load league members.')
        } finally {
            if (membersRequestRef.current === requestId && isCurrent(generation)) setLoading(false)
        }
    }, [leagueId, myMemberId, user?.id, canRead, capture, isCurrent, blockActions, markReady, online, contextCacheKey, ownerIdentity])

    useEffect(() => {
        if (online && contextCacheKey && draftSeasonId && !loading && !membersError && formOwnerRef.current === ownerIdentity) {
            writePersistentCache(contextCacheKey, { members, seasonId: draftSeasonId })
        }
    }, [online, contextCacheKey, draftSeasonId, loading, membersError, members, ownerIdentity])

    useEffect(() => {
        void loadMembers()
        return () => { membersRequestRef.current += 1 }
    }, [loadMembers, epoch, membersAttempt])

    useEffect(() => {
        if (multiTeamMode || !selectedRecipientId || !myMemberId) return
        setParticipantIds([myMemberId, selectedRecipientId])
    }, [multiTeamMode, myMemberId, selectedRecipientId, setParticipantIds])

    useEffect(() => {
        if (returning || !params.analyzerDraftId || analyzerDraftKeyRef.current === params.analyzerDraftId) return
        analyzerDraftKeyRef.current = params.analyzerDraftId
        const draft = takeTradeAnalyzerDraft(params.analyzerDraftId)
        if (!draft || draft.leagueId !== leagueId || draft.actorMemberId !== myMemberId) return
        setSelectedRecipientId(draft.participantMemberIds.length === 2
            ? draft.participantMemberIds.find((id) => id !== myMemberId) ?? null
            : null)
        prefillFromItems(draft.participantMemberIds, draft.items)
    }, [leagueId, myMemberId, params.analyzerDraftId, prefillFromItems, returning])

    useEffect(() => {
        if (!draftSeasonId) return
        if (draftOwnerRef.current !== null) {
            const sameOwner = draftOwnerRef.current === ownerIdentity
            if (!sameOwner) {
                clearTradeComposerDraft()
                draftOwnerRef.current = ownerIdentity
            }
            setDraftReady(Boolean(ownerIdentity))
            return
        }
        if (!ownerIdentity) return
        draftOwnerRef.current = ownerIdentity
        const draft = readTradeComposerDraft(ownerIdentity, visit, mode, sourceTradeId, draftSeasonId)
        // An interrupted URL can still name an old offer or requested player after the team or season changes.
        // Only the exact draft may supply terms on this return, never the original entry prefill.
        if (returning && !draft) {
            router.replace('/trades')
            return
        }
        if (draft) {
            restoredSeasonRef.current = draftSeasonId
            setSourceMultiTeam(draft.multiTeamMode)
            setSelectedRecipientId(draft.selectedRecipientId)
            setNotes(draft.notes)
            setExpirationDays(draft.expirationDays)
            setRosterPlan(draft.rosterPlan)
            setOtherPlans(draft.rosterPlans ?? {})
            pendingTop.current = view?.review === undefined ? view?.scrollTop ?? 0 : 0
            setPicker(draft.picker)
            setValueDetailsOpen(Boolean(view?.details))
            reviewTop.current = view?.review ?? 0
            setReviewing(view?.review !== undefined)
            prefillFromItems(draft.participantIds, draft.items)

            routePrefillKeyRef.current = `${draft.selectedRecipientId}:${params.requestPlayerId ?? ''}:${params.requestPickId ?? ''}`
        }
        setDraftReady(true)
    }, [mode, ownerIdentity, params.requestPickId, params.requestPlayerId, prefillFromItems, sourceTradeId, draftSeasonId, visit, view, returning, router])

    // Opening a player also unmounts this screen, so only a sent or discarded trade drops its draft here.
    const finishedRef = useRef(false)
    const finish = useCallback(() => { finishedRef.current = true; back() }, [back])
    useEffect(() => () => { if (finishedRef.current) clearTradeComposerDraft(visit) }, [visit])

    useEffect(() => {
        if (returning || !canRead() || tradePrefillKey.current === `${ownerIdentity}:${sourceTradeId}`) return
        const generation = capture()
        if (!sourceTradeId || !myMemberId) return
        const capturedOwner = ownerIdentity
        let cancelled = false
        getTradeById(sourceTradeId, myMemberId)
            .then((trade) => {
                if (!cancelled && isCurrent(generation)) setPrefillSettledKey(`${ownerIdentity}:${sourceTradeId}`)
                if (cancelled || !isCurrent(generation) || !ownsOwner(capturedOwner) || !trade || restoredSeasonRef.current) return
                tradePrefillKey.current = `${ownerIdentity}:${sourceTradeId}`
                const prefill = prefillTradeComposerFromTrade(mode, trade)
                setSourceMultiTeam(trade.isMultiTeam)
                setSelectedRecipientId(trade.isMultiTeam ? null : prefill.selectedRecipientId)
                setNotes(prefill.notes)
                setExpirationDays(prefill.expirationDays)
                setRosterPlan(prefillTradeRosterPlan(trade, myMemberId))
                setOtherPlans(Object.fromEntries((trade.participants ?? []).filter(participant => participant.memberId !== myMemberId).map(participant => {
                    const incomingPlan = prefillTradeRosterPlan(trade, participant.memberId)
                    return [participant.memberId, { ...incomingPlan, dropPlayerIds: [], rosterMoves: [] }]
                })))
                prefillFromTrade(trade, myMemberId)
            })
            .catch((error) => {
                if (!cancelled && ownsOwner(capturedOwner) && isCurrent(generation)) {
                    setPrefillSettledKey(`${ownerIdentity}:${sourceTradeId}`)
                    showAlert('Error', getErrorMessage(error) ?? 'Could not load trade.')
                }
            })
        return () => {
            cancelled = true
        }
    }, [mode, myMemberId, ownerIdentity, ownsOwner, prefillFromTrade, sourceTradeId, canRead, capture, isCurrent, epoch, returning])

    useEffect(() => {
        // Roster requests already have a saved selection. Even an empty or rerouted draft wins over its entry URL.
        if (params.rosterVisit || restoredSeasonRef.current || !draftReady) return
        if (multiTeamMode || !selectedRecipientId || loadedParticipantKey !== participantIds.join(',')) return
        const routeKey = `${selectedRecipientId}:${params.requestPlayerId ?? ''}:${params.requestPickId ?? ''}`
        if (routePrefillKeyRef.current === routeKey) return
        const recipient = participantViews.find((participant) => participant.memberId === selectedRecipientId)
        if (!recipient) return
        // A listing can outlive what it offers: the league's live draft takes its own picks off the table, and a player can move or be ruled out.
        if (params.requestPlayerId) {
            if (recipient.roster.some((player) => player.players.id === params.requestPlayerId)) {
                selectParticipantAsset(selectedRecipientId, 'player', params.requestPlayerId)
            } else setRefusedRequest({ memberId: selectedRecipientId, kind: 'player' })
        }
        if (params.requestPickId) {
            if (recipient.picks.some((pick) => pick.pickId === params.requestPickId)) {
                selectParticipantAsset(selectedRecipientId, 'pick', params.requestPickId)
            } else setRefusedRequest({ memberId: selectedRecipientId, kind: 'pick' })
        }
        routePrefillKeyRef.current = routeKey
    }, [
        loadedParticipantKey,
        draftReady,
        params.rosterVisit,
        multiTeamMode,
        params.requestPickId,
        params.requestPlayerId,
        participantIds,
        participantViews,
        selectParticipantAsset,
        selectedRecipientId,
    ])

    const addPartner = useCallback((memberId: string) => {
        if (!canEditPartners || memberId === myMemberId || partnerIds.includes(memberId) ||
            partnerIds.length + 1 >= MAX_TRADE_PARTICIPANTS) return
        if (partnerIds.length === 0) {
            setSelectedRecipientId(memberId)
            return
        }
        setSelectedRecipientId(null)
        setParticipantIds([myMemberId, ...partnerIds, memberId])
    }, [canEditPartners, myMemberId, partnerIds, setParticipantIds])

    const removePartner = useCallback((memberId: string) => {
        if (!canEditPartners) return
        setPicker(undefined)
        const remaining = partnerIds.filter((partnerId) => partnerId !== memberId)
        setSelectedRecipientId(remaining.length === 1 ? remaining[0] : null)
        setParticipantIds([myMemberId, ...remaining])
    }, [canEditPartners, myMemberId, partnerIds, setParticipantIds])

    const items = useMemo(() => buildMultiTeamItems(), [buildMultiTeamItems])
    useEffect(() => {
        let cancelled = false
        if (!ownerIdentity || !leagueId || !myMemberId || !ready) return
        void getRoster(myMemberId, leagueId).then(rows => {
            if (!cancelled) setFullRoster({ owner: ownerIdentity, rows })
        }).catch(() => {})
        return () => { cancelled = true }
    }, [ownerIdentity, leagueId, myMemberId, ready])
    const ownPlanRoster = useMemo(() => [...new Map([
        ...(composer.participantRosters[myMemberId] ?? []),
        ...(fullRoster?.owner === ownerIdentity ? fullRoster.rows : []),
    ].map(row => [row.players.id, row])).values()], [composer.participantRosters, myMemberId, fullRoster, ownerIdentity])
    const rosterPlan = useMemo(() => {
        const incoming = new Set(items.flatMap(item => item.kind === 'player' && item.toMemberId === myMemberId ? [item.playerId] : []))
        const offered = new Set(items.flatMap(item => item.kind === 'player' ? [item.playerId] : []))
        const ownPlayers = new Set(ownPlanRoster.map(row => row.players.id))
        return {
            taxiPlayerIds: rosterPlanDraft.taxiPlayerIds.filter(id => incoming.has(id)),
            irPlayerIds: rosterPlanDraft.irPlayerIds.filter(id => incoming.has(id)),
            dropPlayerIds: rosterPlanDraft.dropPlayerIds.filter(id => ownPlayers.has(id) && !offered.has(id)),
            rosterMoves: rosterPlanDraft.rosterMoves?.filter(move => ownPlayers.has(move.playerId) && !offered.has(move.playerId)),
        }
    }, [items, myMemberId, ownPlanRoster, rosterPlanDraft])
    const rosterPlans = useMemo(() => ({ ...otherPlans, [myMemberId]: rosterPlan }), [otherPlans, myMemberId, rosterPlan])
    const legalityInput = JSON.stringify({ leagueId, memberIds: participantIds, items, plans: rosterPlans })
    const firstCheckAtOnce = useRef(sourceTradeId !== null)
    useEffect(() => {
        let cancelled = false
        if (!leagueId || items.length === 0 || !composer.assetsReady) return
        setRosterPreviews({ teams: [], input: legalityInput })
        const timer = setTimeout(() => {
            firstCheckAtOnce.current = false
            void previewTradeLegality(JSON.parse(legalityInput)).then(teams => {
                if (!cancelled) { setRosterPreviews({ teams, input: legalityInput }); setLegalityError(null) }
            }).catch(error => { if (!cancelled) setLegalityError(getErrorMessage(error)) })
        }, firstCheckAtOnce.current ? 0 : 200)
        return () => { cancelled = true; clearTimeout(timer) }
    }, [legalityInput, leagueId, items.length, composer.assetsReady, legalityAttempt])
    // The first render of edited terms precedes the effect that clears the previous approval.
    const rosterPreviews = previewInput === legalityInput ? checkedTeams : []
    const ownRosterPreview = rosterPreviews.find(team => team.memberId === myMemberId)

    const tradeAnalysis = useDynastyTradeAnalysis({
        debounceMs: 300,
        openedWithTerms: sourceTradeId !== null,
        enabled: ready && composer.assetsReady,
        leagueId,
        memberId: myMemberId,
        scoringSettings: currentLeague?.scoring_settings,
        teams: Math.max(4, members.length + 1),
        faabBudget: currentLeague?.faab_starting_budget ?? 100,
        participants: composer.participantViews,
        items,
    })
    const [held, setHeld] = useState({ ownerIdentity, analysis: tradeAnalysis.analysis })
    if (held.ownerIdentity !== ownerIdentity || tradeAnalysis.analysis && tradeAnalysis.analysis !== held.analysis) {
        setHeld({ ownerIdentity, analysis: tradeAnalysis.analysis })
    }
    const valueAnalysis = items.length === 0 ? null : tradeAnalysis.analysis ?? (tradeAnalysis.loading ? held.analysis : null)
    const valueUpdating = tradeAnalysis.loading && valueAnalysis !== null
    const notesError = validateTradeNotes(notes).error
    const expirationError = validateTradeExpirationDays(expirationDays).error
    const { tradingClosed, tradeDeadline } = useTradeWindow(currentLeague, canRead() ? myMemberId : undefined)
    const closedRef = useRef(tradingClosed)
    closedRef.current = tradingClosed
    const twoTeamDraft = selectedRecipientId
        ? buildTwoTeamTradeComposerPayload(items, myMemberId, selectedRecipientId, {
            notes,
            expirationDaysInput: expirationDays,
            leagueStatus: currentLeague?.status,
            tradeDeadline,
        })
        : null
    const withinItemLimit = items.length <= MAX_TRADE_ITEMS
    const itemLimitMessage = items.length > MAX_TRADE_ITEMS
        ? `This trade has ${items.length} items. Remove ${items.length - MAX_TRADE_ITEMS} to meet the ${MAX_TRADE_ITEMS}-item limit.`
        : items.length === MAX_TRADE_ITEMS
            ? 'Trade item limit reached. Remove an item before selecting another.'
            : null
    const participantLimitMessage = multiTeamMode && participantIds.length >= MAX_TRADE_PARTICIPANTS
        ? participantIds.length > MAX_TRADE_PARTICIPANTS
            ? `This trade has ${participantIds.length} teams. Remove ${participantIds.length - MAX_TRADE_PARTICIPANTS} to meet the ${MAX_TRADE_PARTICIPANTS}-team limit.`
            : 'Trade team limit reached. Remove a team before selecting another.'
        : null
    const proposal = { ownerIdentity, visit, seasonId: draftSeasonId, mode, sourceTradeId, multiTeamMode, selectedRecipientId,
        participantIds, items, notes, expirationDays, rosterPlan, rosterPlans: otherPlans }
    const intent = JSON.stringify(proposal)
    // What a repeat would send twice: the same offer being answered, or a new one with the same terms.
    const offerTarget = `offer:${mode}:${sourceTradeId ?? encodeURIComponent(JSON.stringify([[...participantIds].sort(), items.map(item => JSON.stringify(item)).sort()]))}`
    const { target: changing, run: sendTrade } = useSending(myMemberId ? `trades:${myMemberId}` : null, (sent, target) => {
        if (sent && isSending(target, offerTarget)) finish()
    })
    // The form can change while its own offer is being sent, so the target that was sent counts too.
    const submitting = isSending(changing, offerTarget) || (sentTarget !== null && isSending(changing, sentTarget))
    const retainedAttempt = retainedAttemptRef.current?.ownerIdentity === ownerIdentity &&
        retainedAttemptRef.current.intent === intent ? retainedAttemptRef.current : null
    useEffect(() => {
        if (retainedAttemptRef.current?.intent !== intent) retainedAttemptRef.current = null
    }, [intent])

    // Reconnecting can resolve a different season while this screen is still mounted. Never adopt the old selection into it.
    const expiredRequest = Boolean(params.rosterVisit && restoredSeasonRef.current && draftSeasonId && restoredSeasonRef.current !== draftSeasonId)
    const missingRequest = Boolean(params.rosterVisit && draftReady && (!restoredSeasonRef.current || expiredRequest))
    useEffect(() => {
        if (expiredRequest) clearTradeComposerDraft(visit)
    }, [expiredRequest, visit])
    const [saveFailed, setSaveFailed] = useState(false)
    const [saveAttempt, setSaveAttempt] = useState(0)
    // A saved draft takes precedence on Back. An unfinished or failed offer read has no terms to restore.
    const hasSourceTerms = !sourceTradeId || restoredSeasonRef.current || tradePrefillKey.current === `${ownerIdentity}:${sourceTradeId}`
    const draftToKeep = draftReady && hasSourceTerms && draftOwnerRef.current === ownerIdentity && !submitting && !retainedAttempt ? intent : null
    useEffect(() => {
        recoveryReady.current = false
        if (!draftReady || submitting || missingRequest || !draftSeasonId || seasonError) return
        if (retainedAttempt) { clearTradeComposerDraft(visit); return }
        if (draftToKeep) {
            recoveryReady.current = saveTradeComposerDraft(draftToKeep)
            setSaveFailed(!recoveryReady.current)
        }
    }, [draftReady, draftToKeep, draftSeasonId, seasonError, submitting, retainedAttempt, visit, missingRequest, saveAttempt])

    const requestedPick = params.rosterVisit && items.some(item => item.kind === 'pick' && item.fromMemberId === params.recipientMemberId && item.pickId === params.requestPickId)
        ? params.requestPickId : undefined
    const requestScope = useMemo(() => requestedPick && params.recipientMemberId && user?.id && draftSeasonId
        ? { account: user.id, league: leagueId, viewer: myMemberId, season: draftSeasonId, owner: params.recipientMemberId } : null,
    [requestedPick, params.recipientMemberId, user?.id, leagueId, myMemberId, draftSeasonId])
    const [verification, setVerification] = useState<'checking' | Awaited<ReturnType<typeof checkRosterPick>> | 'failed'>('checking')
    const [checkAttempt, setCheckAttempt] = useState(0)
    const pickScope = useScope(requestScope, requestedPick, reviewing, epoch)
    useEffect(() => {
        if (!requestedPick) { setVerification('checking'); return }
        if (!reviewing || !requestScope || retainedAttempt || !canRead()) return
        const generation = capture()
        const ticket = pickScope.latest(() => isCurrent(generation))
        setVerification('checking')
        void checkRosterPick(requestScope, requestedPick).then(result => ticket.commit(() => setVerification(result)))
            .catch(() => ticket.commit(() => setVerification('failed')))
        return pickScope.supersede
    }, [pickScope, requestedPick, requestScope, reviewing, retainedAttempt, checkAttempt, canRead, capture, isCurrent, epoch])
    const pickUnavailable = requestedPick && (verification === 'unavailable' || (composer.assetsReady &&
        !participantViews.find(team => team.memberId === params.recipientMemberId)?.picks.some(pick => pick.pickId === requestedPick)))
    const checkError = verification === 'failed' ? 'Could not verify the requested pick. Retry before sending.'
        : verification === 'changed' ? 'Your league or season changed. Check again before sending.' : null
    const canSubmitNew = !tradingClosed && !sourceClosed && composer.selectedAssetsAvailable && withinItemLimit &&
        !notesError && !expirationError && (
        multiTeamMode
            ? isMultiTeamTradeSubmittable(participantIds, items)
            : Boolean(selectedRecipientId && twoTeamDraft?.hasOffer && twoTeamDraft.hasRequest && !twoTeamDraft.faabError)
    )
    const canSubmit = canAct() && online && !submitting && !missingRequest && draftSeasonId !== null && !seasonError && Boolean(retainedAttempt || (canSubmitNew && !pickUnavailable &&
        (!reviewing || !requestedPick || verification === 'available')))
    // A lost reply can be retried with the original request even after the window or selection changes, but not offline.
    const sendBlock = !online ? 'offline'
        : retainedAttempt ? undefined
        : tradingClosed || verification === 'closed' ? 'closed'
        : sourceClosed ? replacedBy ? 'replaced' : 'ended'
        : pickUnavailable || (composer.assetsReady && !composer.selectedAssetsAvailable) ? 'unavailable'
        : undefined

    const leave = () => {
        // A trade being sent can no longer be discarded. It goes on, and its result is told on the next screen.
        if (submitting) { back(); return }
        if (items.length === 0) { finish(); return }
        askingToLeave.current = true
        const ask = (title: string, message: string, confirm: string) =>
            confirmAction(title, message, finish, confirm, true, () => { askingToLeave.current = false })
        if (retainedAttempt) ask('Leave this trade?', 'It may already have been sent. Check your offers before you send it again.', 'Leave')
        else ask('Discard this trade?', 'The players and picks you picked will be cleared.', 'Discard')
    }
    const submitOffer = useCallback(async (decision: Decision, write: Write) => {
        if (!ownerIdentity) return
        const submission = { ownerIdentity, token: Symbol('trade-submission') }
        submissionRef.current = submission
        const here = () => ownsOwner(ownerIdentity) && submissionRef.current === submission
        // Only the open review shows why it was not sent.
        const inReview = () => here() && reviewingRef.current
        let written = retainedAttemptRef.current !== null
        try {
            const generation = capture()
            const members = await getLeagueMembers(leagueId)
            if (!decision.stands()) return
            if (!members.some(member => member.id === myMemberId && member.user_id === user?.id)) {
                if (!here()) { decision.stop('You no longer belong to this league.'); return }
                blockActions()
                setMembersError('You no longer belong to this league.')
                return
            }
            if (!retainedAttemptRef.current) {
                if (requestScope && requestedPick) {
                    const ticket = pickScope.latest(() => isCurrent(generation))
                    const verified = await checkRosterPick(requestScope, requestedPick, members).catch(() => 'failed' as const)
                    if (!decision.stands()) return
                    if (verified !== 'available') {
                        if (!ticket.commit(() => setVerification(verified)) || !inReview()) decision.stop('The requested pick could not be confirmed. Check the offer and try again.')
                        return
                    }
                }
                const teams = await previewTradeLegality(JSON.parse(legalityInput))
                if (!decision.stands()) return
                if (here()) setRosterPreviews({ teams, input: legalityInput })
                if (!isTradeRosterLegal(teams.find(team => team.memberId === myMemberId))) {
                    if (!inReview()) decision.stop('It would leave your roster over a limit. Check the offer and try again.')
                    return
                }
            }
            let attempt = retainedAttemptRef.current
            if (attempt?.ownerIdentity !== ownerIdentity || attempt.intent !== intent) attempt = null
            if (!attempt) {
                if (closedRef.current) {
                    if (!inReview()) decision.stop('Trading is closed in this league.')
                    return
                }
                const requestId = crypto.randomUUID()
                let seasonId: string | null = null
                const resolvedSeason = async () => {
                    if (!seasonId) seasonId = await getCurrentSeasonId(leagueId)
                    return seasonId
                }
                // Each try of this offer keeps its request id and sends through its own gate only.
                const guard = (decision: Decision, write: Write) => <Args extends unknown[], Result>(act: (...args: Args) => Promise<Result>) => (...args: Args) => write(() => {
                    if (!decision.stands()) throw new NotSentError('Return to this trade and try again.')
                    if (!retainedAttemptRef.current) {
                        if (closedRef.current) throw new Error('Trading is closed in this league.')
                        // Validation and season reads cannot create an offer. Only a write can lose its reply.
                        retainedAttemptRef.current = attempt
                        written = true
                        clearTradeComposerDraft(visit)
                    }
                    return act(...args)
                }, { requestId })
                let send: Attempt['send']
                if (multiTeamMode) {
                    const input = {
                        requestId,
                        nowMs: Date.now(),
                        mode,
                        editTradeId,
                        counterTradeId,
                        myMemberId,
                        leagueId,
                        rosterPlan,
                        rosterPlans,
                        estimateId: tradeAnalysis.quote?.id,
                        participantMemberIds: [...participantIds],
                        items: items.map((item) => ({ ...item })),
                        notes,
                        expirationDays,
                        leagueStatus: currentLeague?.status,
                        tradeDeadline,
                    }
                    send = (...gate) => {
                        const guarded = guard(...gate)
                        return submitMultiTeamTradeComposer(input,
                            { getCurrentSeasonId: resolvedSeason, proposeMultiTeamTrade: guarded(proposeMultiTeamTrade), counterMultiTeamTrade: guarded(counterMultiTeamTrade), editMultiTeamTrade: guarded(editMultiTeamTrade) })
                    }
                } else {
                    if (!selectedRecipientId || !twoTeamDraft) return
                    const payload = twoTeamDraft.payload
                    const input = {
                        requestId,
                        mode,
                        editTradeId,
                        counterTradeId,
                        myMemberId,
                        leagueId,
                        selectedRecipientId,
                        payload: { ...payload, estimateId: tradeAnalysis.quote?.id, rosterPlan, rosterPlans, offerPlayerIds: [...payload.offerPlayerIds], requestPlayerIds: [...payload.requestPlayerIds],
                            offerPickIds: [...payload.offerPickIds], requestPickIds: [...payload.requestPickIds] },
                    }
                    send = (...gate) => {
                        const guarded = guard(...gate)
                        return submitTradeComposer(input,
                            { getCurrentSeasonId: resolvedSeason, proposeTrade: guarded(proposeTrade), counterTrade: guarded(counterTrade), editTrade: guarded(editTrade) })
                    }
                }
                attempt = { ownerIdentity, intent, send }
            }
            await attempt.send(decision, write)
            const successCopy = tradeComposerSuccessCopy(mode)
            decision.done(successCopy.title, successCopy.message)
            if (here()) {
                retainedAttemptRef.current = null
                finish()
            }
            return true
        } catch (error) {
            // A used key means an earlier try was saved.
            const rejected = wasRefused(error) && getErrorMessage(error) !== 'This request key already belongs to different trade terms.'
            if (error instanceof NotSentError || !inReview()) {
                if (written && !rejected) decision.say('Check your offers', 'The trade may already have been sent. Check your offers before you send it again.')
                else decision.fail(error)
            }
            if (here()) {
                if (rejected) {
                    if (retainedAttemptRef.current) recoveryReady.current = saveTradeComposerDraft(intent)
                    retainedAttemptRef.current = null
                    invalidateSeasonCache(leagueId)
                    void checkSource()
                }
                if (!(error instanceof NotSentError)) setLegalityError(getErrorMessage(error) ?? 'Could not propose trade.')
            }
        } finally {
            if (submissionRef.current === submission) submissionRef.current = null
        }
    }, [
        legalityInput, rosterPlans, capture, isCurrent, blockActions, user?.id, requestedPick, requestScope, pickScope, visit,
        tradeAnalysis.quote?.id,
        rosterPlan,
        finish,
        counterTradeId,
        currentLeague?.status,
        tradeDeadline,
        editTradeId,
        expirationDays,
        items,
        intent,
        leagueId,
        mode,
        multiTeamMode,
        myMemberId,
        notes,
        ownerIdentity,
        ownsOwner,
        participantIds,
        selectedRecipientId,
        checkSource,
        twoTeamDraft,
    ])
    const handleSubmit = async () => {
        if (!canAct() || !ownsOwner(ownerIdentity) || askingToLeave.current || !canSubmit) return
        const decision = decide(mode === 'edit' ? 'save the offer' : mode === 'counter' ? 'send the counteroffer' : 'send the trade')
        setSentTarget(offerTarget)
        const waiting = await sendTrade(decision, sourceTradeId ? `${offerTarget}+${sourceTradeId}` : offerTarget, write => submitOffer(decision, write))
        // The queue sends it now, without this screen.
        if (!waiting || !submissionRef.current || !ownsOwner(ownerIdentity)) return
        submissionRef.current = null
        finish()
    }

    const multiTeamBuilderProps = {
        participants: composer.participantViews,
        items,
        myMemberId,
        faabEnabled,
        allowInactiveTrades: currentLeague?.allow_inactive_trades,
        notes,
        notesError,
        expirationDays,
        expirationError,
        leagueStatus: currentLeague?.status,
        tradeDeadline,
        rosterError: composer.rosterError,
        rosterLoading: !composer.displayReady && !composer.rosterError,
        avgMap: composer.avgMap,
        avgStatsMap: composer.avgStatsMap,
        participantName: composer.participantName,
        onRetry: composer.retry,
        onTogglePlayer: composer.toggleParticipantPlayer,
        onTogglePick: composer.toggleParticipantPick,
        onRemoveAsset: composer.removeParticipantAsset,
        onPlayerDestinationChange: composer.setParticipantPlayerDestination,
        onPickDestinationChange: composer.setParticipantPickDestination,
        onFaabChange: composer.setParticipantFaab,
        onNotesChange: setNotes,
        onExpirationDaysChange: setExpirationDays,
    }

    // Restore against the complete lead, then re-anchor it so its first resize cannot undo the return.
    useLayoutEffect(() => {
        if (!scroller.current || !pendingTop.current || !composer.displayReady || tradeAnalysis.loading || loading) return
        restore(pendingTop.current)
        pendingTop.current = 0
    }, [composer.displayReady, tradeAnalysis.loading, loading, restore, scroller])

    if (!current) {
        return (
            <PageFrame>
                <div className={styles.emptyCenter}><span className={styles.emptyText}>No active league.</span></div>
            </PageFrame>
        )
    }

    const recipientReady = !selectedRecipientId || participantIds.includes(selectedRecipientId) ||
        (!loading && !members.some(member => member.id === selectedRecipientId))
    const editorError = membersError ?? (seasonError ? 'Could not verify the current season.' : null)
    const editorReady = Boolean(editorError || missingRequest || (draftReady && !loading && prefillReady && recipientReady &&
        (participantIds.length < 2 || composer.assetsLoaded || composer.rosterError)))
    const draft = tradeDraft({ items, participants: participantViews, memberId: myMemberId,
        participantName: composer.participantName, notes,
        expiresAt: buildTradeComposerPayload({ offerPlayerIds: [], requestPlayerIds: [], offerPickIds: [], requestPickIds: [],
            notes, offerFaabInput: '0', requestFaabInput: '0', expirationDaysInput: expirationDays,
            leagueStatus: currentLeague?.status, tradeDeadline }).payload.expiresAt ?? null,
        avgMap: composer.avgMap, avgStatsMap: composer.avgStatsMap })
    const incoming = draft.routedItems.filter(item => item.toMemberId === myMemberId)
    const roster = ownPlanRoster.filter(row => !items.some(item => item.kind === 'player' && item.playerId === row.players.id))
    const ownDraft = ownerIdentity && draftOwnerRef.current === ownerIdentity && formOwnerRef.current === ownerIdentity && visit === routeVisit
    const planPreview = online && composer.assetsReady ? ownRosterPreview : undefined
    const completion = { roster, incoming, preview: planPreview, plan: ownDraft ? rosterPlan : null,
        checking: online && composer.assetsReady && !legalityError && !planPreview }
    const pinPlan = Boolean(completion.plan?.dropPlayerIds.length)
    const valueCard = (details: boolean) => (
        <TradeValueCard
            proposal={!details && pinPlan ? { ...completion, plan: null } : completion}
            analysis={valueAnalysis}
            offline={!online}
            loading={tradeAnalysis.loading && !valueUpdating}
            updating={valueUpdating}
            error={tradeAnalysis.error}
            empty={items.length === 0}
            myMemberId={myMemberId}
            participantIds={participantIds}
            participantName={composer.participantName}
            detailsOpen={details && valueDetailsOpen}
            onToggleDetails={details ? () => setValueDetailsOpen(open => !open) : undefined}
            onRetry={tradeAnalysis.retry}
        />
    )
    if (reviewing && !missingRequest && !seasonError) {
        const reviewReady = editorReady && !tradeAnalysis.loading && (rosterPreviews.length > 0 || sendBlock || legalityError)
        return <PageFrame>
            <BeforeTradePlayer.Provider value={() => remember({ review: reviewTop.current, details: valueDetailsOpen })}>
            <TradeLegalityScreen scrollPosition={reviewReady ? reviewTop : undefined} trade={draft} memberId={myMemberId} teams={rosterPreviews}
                loading={!sendBlock && (!canSubmit || rosterPreviews.length === 0)} sendBlock={sendBlock}
                saving={submitting} error={membersError ?? checkError ?? composer.rosterError ?? legalityError}
                onRetry={membersError ? () => setMembersAttempt(value => value + 1) : checkError ? () => setCheckAttempt(n => n + 1) : composer.rosterError ? composer.retry : () => { setLegalityError(null); setLegalityAttempt(value => value + 1) }}
                onClose={() => { setReviewing(false); if (pickUnavailable) composer.retry() }} onSubmit={handleSubmit} mode="propose" retrying={Boolean(retainedAttempt)}
                value={valueCard(false)}
                pinnedPlan={pinPlan && <ProposalPlan proposal={completion} myMemberId={myMemberId} pinned />}
                editor={{ incoming, roster, value: rosterPlan, onChange: next => { setLegalityError(null); setRosterPlan(next) }, avgMap: composer.avgMap, avgStatsMap: composer.avgStatsMap,
                    unavailableMoves: ownRosterPreview?.unavailableMoves, unavailableDestinations: ownRosterPreview?.unavailableDestinations,
                    allowIR: limits ? limits.irSlots > 0 : false, allowTaxi: limits ? limits.taxiSlots > 0 : false }} />
            </BeforeTradePlayer.Provider>
        </PageFrame>
    }

    return (
        <PageFrame>
            <PageHeader
                title={tradeComposerTitle(mode)}
                showTitle
                onBack={leave}
                backLabel="Cancel trade proposal"
                actions={(
                    <HeaderAction title={submitting ? 'Sending…' : 'Review'} disabled={!canSubmit} onClick={() => {
                        reviewTop.current = 0
                        setPicker(undefined)
                        setVerification('checking')
                        setReviewing(true)
                        void checkSource()
                    }}
                        aria-label="Review trade proposal" targetId="trade-submit" />
                )}
            />
            <DeferredContent ready={editorReady} key={ownerIdentity} style={SCROLL_REGION}>
            <BeforeTradePlayer.Provider value={sheet => {
                remember({ details: valueDetailsOpen, scrollTop: scroller.current?.scrollTop })
                // Picker state belongs to this trip, not to the submission identity or every scroll event.
                if (draftToKeep && draftSeasonId && !missingRequest && sheet?.picker) recoveryReady.current = saveTradeComposerDraft(JSON.stringify({ ...proposal, picker: sheet.picker }))
            }}>
            {/* The editor scrolls to hold its controls still when something is added above them, which would carry these out of sight. */}
            <div className={styles.notices} style={{ paddingInline: padX }}>
                {tradingClosed ? (
                    <div className={styles.lockBanner}>
                        <span className={styles.lockBannerText}>Trades are locked only from the trade deadline until the champion is finalized.</span>
                    </div>
                ) : null}
                {saveFailed ? <ErrorBanner message="Could not save your changes. Retry before leaving this trade." onRetry={() => setSaveAttempt(n => n + 1)} /> : null}
                {pickUnavailable && requestScope ? <div className={styles.lockBanner} role="alert">
                    <span className={styles.lockBannerText}>Pick unavailable from {composer.participantName(requestScope.owner)}. Remove it to continue.</span>
                </div> : null}
                {refusedRequest && refusedRequest.memberId === selectedRecipientId && !items.some(item => item.fromMemberId === selectedRecipientId) ? (
                    <div className={styles.lockBanner} role="alert">
                        <span className={styles.lockBannerText}>That {refusedRequest.kind} isn’t available from {composer.participantName(selectedRecipientId)}.</span>
                    </div>
                ) : null}
                {replacedBy && !submitting && !retainedAttempt ? (
                    <ChangedOffer onReopen={() => router.push(`/trades?tab=offers&tradeId=${replacedBy}`)} />
                ) : sourceClosed && !submitting && !retainedAttempt ? (
                    <div className={styles.lockBanner} role="alert">
                        <span className={styles.lockBannerText}>This offer is no longer open.</span>
                    </div>
                ) : null}
            </div>
            <ScrollArea key="editor" ref={scrollRef} style={FILL} contentClassName={styles.scrollContent} contentStyle={{ paddingInline: padX }} data-testid="trade-editor">
                <div ref={leadRef} className={styles.lead}>
                    {itemLimitMessage ? (
                        <div className={styles.lockBanner} role="alert" aria-live="polite" data-testid="trade-item-limit">
                            <span className={styles.lockBannerText}>{itemLimitMessage}</span>
                        </div>
                    ) : null}
                    {participantLimitMessage ? (
                        <div className={styles.lockBanner} role="alert" aria-live="polite" data-testid="trade-participant-limit">
                            <span className={styles.lockBannerText}>{participantLimitMessage}</span>
                        </div>
                    ) : null}
                    {missingRequest ? <span className={styles.emptyText} role="alert">This request is no longer saved. Return to the roster and request the pick again.</span>
                    : editorError ? (
                        <>
                            <ErrorBanner message={editorError} onRetry={() => setMembersAttempt(value => value + 1)} />
                            <EmptyState icon="error-outline" message="Teams unavailable"
                                description="Retry to load the league members available for this trade."
                                fullScreen={false} framed />
                        </>
                    ) : (
                        <>
                            {draft.routedItems.length > 0 ? <TradeRouteOverview trade={draft} myMemberId={myMemberId} /> : null}
                            {valueCard(true)}
                            {valueDetailsOpen && items.length > 0 ? (
                                <TradeAnalysisSummary proposal updating={valueUpdating} players={Object.values(composer.participantRosters).flat()} analysis={valueAnalysis}
                                    calculatedAt={tradeAnalysis.quote?.createdAt} participantName={composer.participantName}
                                    loading={tradeAnalysis.loading && !valueUpdating} inset={false} />
                            ) : null}
                            <TradePartnersCard
                                partnerIds={partnerIds}
                                members={members}
                                editable={canEditPartners}
                                canAdd={participantIds.length < MAX_TRADE_PARTICIPANTS && partnerIds.length + 1 < MAX_TRADE_PARTICIPANTS}
                                loading={loading}
                                teamName={composer.participantName}
                                onAdd={addPartner}
                                onRemove={removePartner}
                            />
                        </>
                    )}
                </div>
                {!editorError && !missingRequest && composer.participantViews.length >= 2 ? (
                    <ReturningPicker.Provider value={picker}>
                        <MultiTeamTradeBuilder {...multiTeamBuilderProps} />
                    </ReturningPicker.Provider>
                ) : null}
            </ScrollArea>
            </BeforeTradePlayer.Provider>
            </DeferredContent>
        </PageFrame>
    )
}


function HeaderAction({ title, onClick, disabled = false, 'aria-label': ariaLabel, targetId }: { title: string; onClick: () => void; disabled?: boolean; 'aria-label'?: string; targetId?: string }) {
    return (
        <button
            type="button"
            onClick={onClick}
            className={disabled ? styles.submitButtonDisabled : styles.submitButton}
            disabled={disabled}
            aria-label={ariaLabel ?? title}
            data-testid={targetId}
            id={targetId}
        >
            <span className={disabled ? styles.submitTextDisabled : styles.submitText}>{title}</span>
        </button>
    )
}
