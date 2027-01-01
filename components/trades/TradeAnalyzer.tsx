import { TRADE_FORMULA_VERSION } from '@pancake/core'
import { ScreenStatusScrollView as ScrollView } from '@/components/ui/ScreenStatusOverlay'
import { DeferredContent } from '@/components/ui/DeferredContent'
import { ErrorBanner } from '@/components/ui/ErrorBanner'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { DynastyTradeAnalysis } from '@pancake/core'
import { TradeAnalysisSummary } from '@/components/trades/TradeAnalysisSummary'
import { TradeValueCard } from '@/components/trades/TradeValueCard'
import { spacing } from '@/constants/tokens'
import { cx } from '@/lib/cx'
import { usePageMetrics } from '@/components/ui/Page'
import { useLeagueContext } from '@/contexts/league-context'
import { useStartsOverOnReturn } from '@/contexts/kept-tab'
import { useAuth } from '@/hooks/use-auth'
import { useDynastyTradeAnalysis } from '@/hooks/use-dynasty-trade-analysis'
import { useMultiTeamTradeComposer } from '@/hooks/use-multi-team-trade-composer'
import { useOnlineStatus } from '@/hooks/use-online-status'
import { getLeagueMembers } from '@/lib/league'
import {
    dynastyAnalyzerLatestScopeCacheKey,
    dynastyAnalyzerRouteSignature,
    dynastyAnalyzerSnapshotCacheKey,
    dynastyScoringSignature,
    type DynastyAnalyzerCacheScope,
} from '@/lib/dynasty-decisions'
import { sessionGeneration } from '@/lib/session-cache-registry'
import { readPersistentCache, writePersistentCache } from '@/lib/persistent-cache'
import type { Trade } from '@/lib/trades'
import type { TradeComposerMember } from '@/lib/trade-ui-model'
import styles from './TradeAnalyzer.module.css'

/** The scroll view's content box, which ScreenStatusScrollView reads to keep room for the status notice. */
const CONTENT = { width: '100%', alignSelf: 'center', gap: spacing.md, paddingTop: spacing.md, paddingBottom: spacing['2xl'] } as const

type Snapshot = {
    modelVersion: string
    analysis: DynastyTradeAnalysis
    participantNames: Record<string, string>
    savedAt: string
    leagueId: string
    memberId: string
}

export default function TradeAnalyzer({ prefillTrade }: { prefillTrade: Trade }) {
    // Its effects rebuild the trade from the start, so a kept page would show the old one and then empty.
    useStartsOverOnReturn()
    const { user } = useAuth()
    const { padX } = usePageMetrics()
    const { current, currentLeague } = useLeagueContext()
    const myMemberId = current?.id ?? ''
    const leagueId = currentLeague?.id ?? ''
    const online = useOnlineStatus()
    const membersKey = user?.id && myMemberId && leagueId ? `pancake:analyzer-members:v1:${user.id}:${myMemberId}:${leagueId}` : null
    const [members, setMembers] = useState<TradeComposerMember[]>(() => membersKey ? readPersistentCache<TradeComposerMember[]>(membersKey) ?? [] : [])
    const [membersLoaded, setMembersLoaded] = useState(() => Boolean(membersKey && readPersistentCache<TradeComposerMember[]>(membersKey)))
    const [networkUnavailable, setNetworkUnavailable] = useState(false)
    const [membersRetryToken, setMembersRetryToken] = useState(0)
    const prefillRef = useRef('')
    const composer = useMultiTeamTradeComposer({
        enabled: Boolean(myMemberId && leagueId),
        myMemberId,
        leagueId,
        myTeamName: current?.team_name ?? 'Your team',
        members,
        faabEnabled: currentLeague?.waiver_mode === 'faab',
        allowInactiveTrades: currentLeague?.allow_inactive_trades,
    })
    const participantName = composer.participantName
    const resetComposer = composer.reset
    const prefillFromTrade = composer.prefillFromTrade
    const buildMultiTeamItems = composer.buildMultiTeamItems
    const items = useMemo(() => buildMultiTeamItems(), [buildMultiTeamItems])
    const networkAvailable = online && !networkUnavailable
    const teamCount = Math.max(4, members.length + 1)
    const faabBudget = currentLeague?.faab_starting_budget ?? 100
    const { analysis, calculatedAt, seasonYear, loading, error, retry: retryAnalysis } = useDynastyTradeAnalysis({
        debounceMs: 300,
        enabled: composer.assetsReady,
        leagueId,
        memberId: myMemberId,
        tradeId: prefillTrade.id,
        scoringSettings: currentLeague?.scoring_settings,
        teams: teamCount,
        faabBudget,
        participants: composer.participantViews,
        historicalPicks: prefillTrade.routedItems.filter(item => item.kind === 'pick'),
        items,
    })
    const latestScopeKey = user?.id && myMemberId && leagueId
        ? dynastyAnalyzerLatestScopeCacheKey({ userId: user.id, memberId: myMemberId, leagueId })
        : null
    const lastCompleteScope = latestScopeKey ? readPersistentCache<DynastyAnalyzerCacheScope>(latestScopeKey) : null
    const liveCacheScope = useMemo<DynastyAnalyzerCacheScope | null>(() =>
        user?.id && myMemberId && leagueId && seasonYear != null ? {
            userId: user.id,
            memberId: myMemberId,
            leagueId,
            seasonYear,
            scoringSignature: dynastyScoringSignature(currentLeague?.scoring_settings),
            teams: teamCount,
            faabBudget,
        } : null,
    [currentLeague?.scoring_settings, faabBudget, leagueId, myMemberId, seasonYear, teamCount, user?.id])
    const cacheScope = liveCacheScope ?? lastCompleteScope
    const routeSignature = dynastyAnalyzerRouteSignature(items)
    const snapshotKey = cacheScope && routeSignature
        ? dynastyAnalyzerSnapshotCacheKey(cacheScope, `revaluation:${prefillTrade.id}:${routeSignature}`)
        : null
    const storedSnapshot = snapshotKey ? readPersistentCache<Snapshot>(snapshotKey) : null
    const cachedSnapshot = storedSnapshot?.leagueId === leagueId && storedSnapshot.memberId === myMemberId &&
        storedSnapshot.modelVersion === TRADE_FORMULA_VERSION ? storedSnapshot : null

    useEffect(() => {
        const cachedMembers = membersKey ? readPersistentCache<TradeComposerMember[]>(membersKey) : null
        setMembers(cachedMembers ?? [])
        setMembersLoaded(Boolean(cachedMembers))
        setNetworkUnavailable(false)
        prefillRef.current = ''
        resetComposer()
    }, [leagueId, membersKey, myMemberId, prefillTrade, resetComposer, user?.id])

    useEffect(() => {
        let active = true
        if (!leagueId || !online) return
        void getLeagueMembers(leagueId).then((rows) => {
            if (!active) return
            const available = rows.filter((member) => member.id !== myMemberId)
            if (membersKey) writePersistentCache(membersKey, available)
            setMembers(available)
            setMembersLoaded(true)
            setNetworkUnavailable(false)
        }).catch(() => {
            if (active) { setNetworkUnavailable(true); setMembersLoaded(true) }
        })
        return () => { active = false }
    }, [leagueId, membersKey, myMemberId, online, membersRetryToken, user?.id])

    useEffect(() => {
        if (prefillRef.current === prefillTrade.id) return
        prefillRef.current = prefillTrade.id
        prefillFromTrade(prefillTrade, myMemberId)
    }, [myMemberId, prefillFromTrade, prefillTrade])

    useEffect(() => {
        if (!liveCacheScope || !latestScopeKey || !snapshotKey || loading || error || !analysis || analysis.assets.length === 0) return
        writePersistentCache(snapshotKey, {
            modelVersion: TRADE_FORMULA_VERSION,
            analysis,
            participantNames: Object.fromEntries(analysis.teams.map((team) => [team.memberId, participantName(team.memberId)])),
            savedAt: new Date().toISOString(),
            leagueId,
            memberId: myMemberId,
        })
        writePersistentCache(latestScopeKey, liveCacheScope)
    }, [analysis, latestScopeKey, leagueId, liveCacheScope, myMemberId, participantName, snapshotKey, loading, error])

    // Only the displayed result may bridge a recheck. A persisted snapshot is for offline use, not a live quote.
    const valuation = JSON.stringify([sessionGeneration(), user?.id, leagueId, myMemberId, prefillTrade.id, prefillTrade.version,
        routeSignature, dynastyScoringSignature(currentLeague?.scoring_settings), teamCount, faabBudget])
    const last = useRef<{ valuation: string; analysis: DynastyTradeAnalysis; calculatedAt: string | null } | null>(null)
    const previous = loading && !error && networkAvailable && last.current?.valuation === valuation ? last.current : null
    useLayoutEffect(() => {
        if (analysis) last.current = { valuation, analysis, calculatedAt }
        else if (!previous) last.current = null
    }, [analysis, calculatedAt, previous, valuation])
    const shownAnalysis = analysis ?? previous?.analysis ?? (!networkAvailable ? cachedSnapshot?.analysis ?? null : null)
    const offlineWithoutValue = !online && !shownAnalysis
    const analysisParticipantName = useCallback((memberId: string) => {
        const liveName = participantName(memberId)
        return liveName === 'Unnamed' ? cachedSnapshot?.participantNames?.[memberId] ?? liveName : liveName
    }, [cachedSnapshot?.participantNames, participantName])
    const failure = composer.rosterError || (networkUnavailable ? 'Could not load league teams.' : null)
    const retry = () => { setMembersRetryToken((value) => value + 1); composer.retry(); retryAnalysis() }
    const contentStyle = { ...CONTENT, paddingInline: padX }

    if (error != null) return (
        <ScrollView contentContainerStyle={contentStyle}>
            <ErrorBanner message={error || undefined} onRetry={retryAnalysis} />
        </ScrollView>
    )

    return (
        <DeferredContent ready={!online || Boolean(failure) || (membersLoaded && composer.assetsReady)}>
            <ScrollView contentContainerStyle={contentStyle}>
                <div className={styles.actions}>
                    <span className={styles.caption}>
                        {previous ? 'Updating values…' : online ? analysis && 'Valued with current inputs'
                            : offlineWithoutValue ? 'No matching saved value.' : 'Offline. Showing the last saved value.'}
                    </span>
                    <button
                        type="button"
                        className={cx(styles.revalue, (!networkAvailable || loading) && styles.disabled)}
                        onClick={retryAnalysis}
                        disabled={!networkAvailable || loading}
                        aria-label="Revalue trade analysis"
                    >
                        <span className={styles.revalueText}>Revalue</span>
                    </button>
                </div>
                {failure ? (
                    <button type="button" className={styles.errorRow} onClick={retry} aria-label="Retry trade analysis">
                        <span role="alert" className={styles.errorText}>{failure} Tap to retry.</span>
                    </button>
                ) : null}
                {failure && !shownAnalysis ? null : <><TradeValueCard
                    analysis={shownAnalysis}
                    offline={offlineWithoutValue}
                    loading={loading && !previous}
                    updating={Boolean(previous)}
                    empty={false}
                    myMemberId={myMemberId}
                    participantIds={composer.participantIds}
                    participantName={analysisParticipantName}
                />
                <TradeAnalysisSummary players={Object.values(composer.participantRosters).flat()} analysis={shownAnalysis}
                    calculatedAt={calculatedAt ?? previous?.calculatedAt ?? undefined} participantName={analysisParticipantName}
                    loading={loading && !previous} updating={Boolean(previous)} cached={!analysis && !previous && Boolean(shownAnalysis)} inset={false} /></>}
            </ScrollView>
        </DeferredContent>
    )
}
