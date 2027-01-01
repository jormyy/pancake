import { readScreenView } from '@/lib/cache/screen-cache'
import { screenScope } from '@/lib/cache/screen-scope'
import { rosterViewData, type RosterView } from '@/lib/cache/view-types'
import { DeferredContent } from '@/components/ui/DeferredContent'
import { readPersistentCache, writePersistentCache } from '@/lib/persistent-cache'
import { useDraftActivity as useModalActivity } from '@/components/league/draft-room/useDraftActivity'
import { useLocalSearchParams, useRouter } from '@/lib/navigation'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useLeagueContext } from '@/contexts/league-context'
import { countLabel } from '@/lib/format'
import { useScope } from '@/hooks/use-scope'
import { useTradePlayerReturn } from '@/hooks/use-trade-player-return'
import { useTradeWindow } from '@/hooks/use-trade-window'
import { leaguePickSlotsChanged, leagueResourceAffects, listenForLeagueChanges } from '@/lib/league-changes'
import { pickSlotNumber } from '@/lib/picks'
import { RosterPlayer } from '@/lib/roster'
import { compareRosterBySlot } from '@/lib/roster-slots'
import { EMPTY_AVG_MAP, EMPTY_STATS_MAP, type RosterAverage, type RosterStatsMaps } from '@/lib/roster-stats'
import { getCurrentSeasonId, getPicksForMembers, type TradePickItem } from '@/lib/trades'
import { getLeagueMembers } from '@/lib/league'
import { sessionOwner } from '@/lib/session-cache-registry'
import { readAssetLocks } from '@/lib/locked-assets'
import { checkRosterPick } from '@/lib/roster-pick-request'
import { startRosterPickDraft } from '@/lib/trade-composer-draft'
import { EmptyState } from '@/components/EmptyState'
import { ReadOnlyRosterPlayerItem, RosterPickItem, RosterSectionBand } from '@/components/roster/RosterItems'
import { Button, ErrorBanner, LoadingState, Page, PageHeader, usePageMetrics } from '@/components/ui'
import { cx } from '@/lib/cx'
import { ScrollArea } from '@/components/ui/ScrollArea'
import styles from './team-roster.module.css'

import { useGoBack } from '@/components/ui/useGoBack'
import { partitionRoster, rosterLimits } from '@/lib/roster-capacity'

// The scroller fills its frame from a zero basis.
const FILL = { flex: 1 }

const EMPTY_ROSTER: RosterPlayer[] = []
type TeamRosterCache = {
    roster: RosterPlayer[]
    picks?: TradePickItem[]
    averages: [string, number][]
    stats: [string, RosterAverage][]
}
type TeamRosterResource = {
    scope: string
    roster: RosterPlayer[]
    season?: string
    picks: TradePickItem[] | null
    stats: RosterStatsMaps
}

function readRosterResource(scope: string | null): TeamRosterResource | null {
    const cached = scope ? readPersistentCache<TeamRosterCache>(`pancake:team-roster:v1:${scope}`) : null
    return cached && scope ? {
        scope,
        roster: cached.roster,
        // Pre-existing cache entries may lack picks; leave null until fresh view_roster arrives so an empty state never flashes.
        picks: Array.isArray(cached.picks) ? cached.picks : null,
        stats: { avgMap: new Map(cached.averages), avgStatsMap: new Map(cached.stats) },
    } : null
}

// Match League > Picks ordering so multiple picks in the same round sort by shown slot rather than pick UUID.
function compareRosterPicks(a: TradePickItem, b: TradePickItem): number {
    return (
        a.seasonYear - b.seasonYear ||
        a.round - b.round ||
        (pickSlotNumber(a) ?? Number.MAX_SAFE_INTEGER) - (pickSlotNumber(b) ?? Number.MAX_SAFE_INTEGER) ||
        a.originalTeamName.localeCompare(b.originalTeamName) ||
        a.pickId.localeCompare(b.pickId)
    )
}

export default function TeamRosterScreen() {
    const { push } = useRouter()
    const back = useGoBack('/league')
    const { padX, compact } = usePageMetrics()
    const { memberId, teamName } = useLocalSearchParams<{ memberId: string; teamName: string }>()
    const { current, currentLeague, membershipStatus, membershipValidated, membershipError, online, refresh } = useLeagueContext()
    const limits = rosterLimits(currentLeague)
    const scope = memberId && current && currentLeague ? `${current.id}:${currentLeague.id}:${memberId}` : null
    const leagueId = currentLeague?.id
    const { canRead, capture, isCurrent, epoch } = useModalActivity(scope)
    const [resource, setResource] = useState<TeamRosterResource | null>(() => readRosterResource(scope))
    const [loading, setLoading] = useState(true)
    const [failure, setFailure] = useState<{ scope: string; message: string } | null>(null)
    const [attempt, setAttempt] = useState(0)
    const ownsRoster = scope !== null && resource?.scope === scope
    const roster = ownsRoster ? resource.roster : EMPTY_ROSTER
    const picks = ownsRoster ? resource.picks : null
    const { avgMap, avgStatsMap } = ownsRoster ? resource.stats : { avgMap: EMPTY_AVG_MAP, avgStatsMap: EMPTY_STATS_MAP }
    const loadError = failure?.scope === scope ? failure.message : null
    const { tradingClosed } = useTradeWindow(currentLeague, canRead() ? current?.id : undefined)
    const canProposeTrade = !!scope && memberId !== current?.id && !tradingClosed
    const viewedTeamName = teamName ?? (memberId === current?.id ? current?.team_name : undefined) ?? ''

    const account = sessionOwner()
    const scroll = useRef<HTMLDivElement>(null)
    const returned = useRef(false)
    const { view, remember, restore } = useTradePlayerReturn(JSON.stringify(['team-roster', account, scope, window.history?.state?.key]))
    useLayoutEffect(() => {
        if (!view || !ownsRoster || !scroll.current || returned.current) return
        returned.current = true
        restore(scroll.current)
        const focus = view.profileFocus
        if (focus) document.getElementById(focus.rowId)?.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true })
    }, [ownsRoster, restore, view])
    const viewer = current?.id
    const season = ownsRoster ? resource.season : undefined
    const eligible = canProposeTrade && membershipValidated && !membershipError && online && canRead() && !loading && !loadError
    const [verified, setVerified] = useState<{ resource: TeamRosterResource; ids: Set<string>; name: string } | null>(null)
    const [pickError, setPickError] = useState<{ message: string; refresh?: boolean; pickId?: string } | null>(null)
    const verification = useScope(scope, account, season, eligible, epoch, attempt)
    const pending = useRef(false)
    const requestable = eligible && verified?.resource === resource ? verified : null

    useEffect(() => {
        setVerified(null)
        setPickError(null)
        if (!eligible || !viewer || !account || !season || !leagueId || !resource?.picks?.length) return
        const generation = capture()
        const ticket = verification.latest(() => isCurrent(generation))
        // ViewContext.stale describes the shared statistics queue. Confirm the season and tradeable inventory independently.
        void Promise.all([getLeagueMembers(leagueId), getPicksForMembers([memberId], leagueId, { tradeableOnly: true }), getCurrentSeasonId(leagueId)])
            .then(([members, available, seasonId]) => ticket.commit(() => {
                if (seasonId !== season) return
                const owner = members.find(team => team.id === memberId)
                if (!owner || !members.some(team => team.id === viewer && team.user_id === account)) return
                setVerified({ resource, ids: new Set(available[memberId]?.map(pick => pick.pickId)), name: owner.team_name || viewedTeamName || 'this team' })
            }))
            .catch(() => ticket.commit(() => setPickError({ message: 'Could not check which picks are available.' })))
        return () => { verification.supersede(); pending.current = false }
    }, [verification, eligible, viewer, account, season, leagueId, memberId, viewedTeamName, resource, capture, isCurrent, epoch])

    const requestPick = async (pickId: string) => {
        if (pending.current || !requestable?.ids.has(pickId) || !viewer || !account || !leagueId || !season || !canRead()) return
        const generation = capture()
        const ticket = verification.latest(() => isCurrent(generation))
        pending.current = true
        let opening = false
        setPickError(null)
        try {
            const status = await checkRosterPick({ account, league: leagueId, season, viewer, owner: memberId }, pickId)
            ticket.commit(() => {
                if (status !== 'available') {
                    setVerified(null)
                    const message = status === 'unavailable' ? `Pick unavailable from ${requestable.name}`
                        : status === 'closed' ? 'Trading is closed in this league.' : 'Your league or season changed.'
                    setPickError({ message, refresh: true, pickId })
                    return
                }
                const rosterVisit = startRosterPickDraft(account, leagueId, season, viewer, memberId, pickId)
                if (!rosterVisit) {
                    setPickError({ message: 'Could not save a separate trade. Your other drafts are unchanged.', pickId })
                    return
                }
                // Keep the return target on this roster history entry, not on every future visit to this team.
                window.history.replaceState({ ...window.history.state, returnPickId: pickId }, '')
                push({ pathname: '/(modals)/propose-trade', params: { recipientMemberId: memberId, requestPickId: pickId, rosterVisit } })
                opening = true
            })
        } catch {
            ticket.commit(() => setPickError({ message: 'Could not check this pick.', pickId }))
        } finally {
            if (!opening) ticket.commit(() => { pending.current = false })
        }
    }

    const restoreFocus = (el: HTMLButtonElement | null, pickId: string) => {
        if (!el || window.history.state?.returnPickId !== pickId) return
        window.history.replaceState({ ...window.history.state, returnPickId: null }, '')
        el.focus()
    }

    useEffect(() => {
        setResource(readRosterResource(scope))
    }, [scope])

    useEffect(() => {
        if (!leagueId || !memberId || !scope) return
        return listenForLeagueChanges(leagueId, change => {
            const pickSlotChanged = change.topic === 'version' && leaguePickSlotsChanged(change)
            if (!pickSlotChanged && change.topic !== 'roster' && change.topic !== 'inventory') return
            if (change.topic === 'inventory' && !leagueResourceAffects(change, ['season', 'picks'], { memberId })) return
            if (!pickSlotChanged && change.scopes && !change.scopes.some(row => !row.member_id || row.member_id === memberId)) return
            setAttempt(value => value + 1)
        })
    }, [leagueId, memberId, scope])

    useEffect(() => {
        if (!memberId || !leagueId || !scope || !viewer) {
            setLoading(false)
            return
        }
        if (!canRead()) return
        const generation = capture()
        let cancelled = false
        setFailure(null)
        setLoading(true)
        let rosterLoaded = false

        void (async () => {
            const view = rosterViewData(await readScreenView<RosterView>(screenScope('roster', leagueId, viewer, { targetMemberId: memberId })))
            const nextRoster = view.roster
            const nextPicks = Array.isArray(view.picks) ? view.picks : null
            if (cancelled || !isCurrent(generation)) return
            rosterLoaded = true
            let stats: RosterStatsMaps
            try {
                stats = { avgMap: view.avgMap, avgStatsMap: view.avgStatsMap }
            } catch (error) {
                if (!cancelled && isCurrent(generation)) setResource((previous) => previous?.scope === scope ? previous : {
                    scope, roster: nextRoster, picks: nextPicks, stats: { avgMap: EMPTY_AVG_MAP, avgStatsMap: EMPTY_STATS_MAP },
                })
                throw error
            }
            if (cancelled || !isCurrent(generation)) return
            writePersistentCache<TeamRosterCache>(`pancake:team-roster:v1:${scope}`, {
                roster: nextRoster,
                ...(nextPicks !== null ? { picks: nextPicks } : {}),
                averages: [...stats.avgMap],
                stats: [...stats.avgStatsMap],
            })
            setResource({ scope, roster: nextRoster, picks: nextPicks, stats,
                season: view.context?.leagueId === leagueId && view.context.memberId === viewer
                    ? view.context.seasonId ?? undefined : undefined })
        })()
            .catch((error) => {
                console.error(error)
                if (!cancelled && isCurrent(generation)) setFailure({ scope, message: rosterLoaded
                    ? 'Failed to load player averages. Tap to retry.'
                    : 'Failed to load roster. Tap to retry.' })
            })
            .finally(() => {
                if (!cancelled && isCurrent(generation)) setLoading(false)
            })

        return () => {
            cancelled = true
        }
    }, [current, viewer, memberId, leagueId, scope, attempt, canRead, capture, isCurrent, epoch])

    const partitioned = useMemo(() => partitionRoster(roster), [roster])
    const active = useMemo(() => [...partitioned.active].sort(compareRosterBySlot), [partitioned])
    const ir = useMemo(() => [...partitioned.ir].sort(compareRosterBySlot), [partitioned])
    const taxi = useMemo(() => [...partitioned.taxi].sort(compareRosterBySlot), [partitioned])
    const sortedPicks = useMemo(() => (picks ? [...picks].sort(compareRosterPicks) : null), [picks])

    const renderSection = (label: string, items: RosterPlayer[], capacity: number, empty: string, tone?: 'taxi') => {
        const size = Math.max(items.length, capacity)
        if (size === 0) return null
        return (
            <div className={styles.card}>
                <RosterSectionBand label={label} tone={tone} />
                {items.map((item, index) => (
                    <div key={item.id} id={`team-roster-${item.id}`} className={index < size - 1 ? styles.rowDivider : styles.view}>
                        <ReadOnlyRosterPlayerItem
                            item={item}
                            avgFpts={avgMap.get(item.players.id)}
                            avgMinutes={avgStatsMap.get(item.players.id)?.avg_minutes_played}
                            onClick={() => {
                                const list = scroll.current
                                const focused = list?.querySelector('button:focus-visible')
                                remember({
                                    scrollTop: list?.scrollTop,
                                    profileFocus: focused ? { rowId: `team-roster-${item.id}`, label: `Open ${item.players.display_name}` } : undefined,
                                })
                                push({ pathname: '/player/[id]', params: { id: item.players.id } })
                            }}
                        />
                    </div>
                ))}
                {Array.from({ length: Math.max(0, capacity - items.length) }, (_, index) => (
                    <div key={`empty-${index}`} className={cx(styles.emptySlot, items.length + index < size - 1 && styles.rowDivider)}>
                        <span className={styles.emptySlotText}>{empty}</span>
                    </div>
                ))}
            </div>
        )
    }

    const renderPicksSection = () => {
        if (sortedPicks === null) return null
        const notice = pickError && (pickError.refresh ? (
            <div role="alert" className={styles.pickAlert}>
                <span>{pickError.message}</span>
                <Button title="Refresh" size="sm" onClick={() => { void refresh(); setAttempt(n => n + 1) }} />
            </div>
        ) : <ErrorBanner message={pickError.message} onRetry={() => pickError.pickId ? void requestPick(pickError.pickId) : setAttempt(n => n + 1)} />)
        return (
            <div className={styles.card}>
                <RosterSectionBand
                    label="Draft picks"
                    detail={<span className={styles.bandHint}>{countLabel(sortedPicks.length, 'pick')}</span>}
                />
                {!pickError?.pickId ? notice : null}
                {sortedPicks.length > 0 ? sortedPicks.map((pick, index) => (
                    <div key={pick.pickId} className={index < sortedPicks.length - 1 ? styles.rowDivider : styles.view}>
                        <RosterPickItem pick={pick} myTeamName={requestable?.name ?? viewedTeamName}
                            onRequest={requestable?.ids.has(pick.pickId) && !readAssetLocks(pick).length ? () => requestPick(pick.pickId) : undefined}
                            requestRef={el => restoreFocus(el, pick.pickId)} />
                        {pickError?.pickId === pick.pickId ? notice : null}
                    </div>
                )) : (
                    <div className={styles.emptySlot}>
                        <span className={styles.emptySlotText}>No draft picks</span>
                    </div>
                )}
            </div>
        )
    }

    return (
        <Page title={teamName ?? 'Team roster'}>
            <PageHeader
                title={teamName ?? 'Team roster'}
                showTitle
                reserveMeta
                meta={roster.length > 0
                    ? `${active.length} active${ir.length > 0 ? ` · ${ir.length} IR` : ''}${taxi.length > 0 ? ` · ${taxi.length} taxi` : ''}`
                    : undefined}
                onBack={() => back()}
                backLabel="Close team roster"
                actions={canProposeTrade ? (
                    <Button
                        title={compact ? 'Trade' : 'Propose trade'}
                        size="sm"
                        onClick={() => push({ pathname: '/(modals)/propose-trade', params: { recipientMemberId: memberId } })}
                        aria-label={`Propose trade with ${teamName ?? 'this team'}`}
                    />
                ) : null}
            />

            <ScrollArea ref={scroll} style={FILL} busy={loading} contentClassName={styles.listContent} contentStyle={{ paddingInline: padX }}>
                {loadError ? <ErrorBanner message={loadError} onRetry={() => setAttempt((value) => value + 1)} /> : null}
                <DeferredContent className={styles.sections} ready={ownsRoster || Boolean(loadError) || !memberId || !scope}>
                {!memberId ? (
                    <span className={styles.plain}>Choose a team to view its roster.</span>
                ) : !scope ? (
                    membershipStatus === 'loading' ? <LoadingState />
                        : membershipStatus === 'unavailable'
                            ? <ErrorBanner message="League access is unavailable. Tap to retry." onRetry={() => { void refresh() }} />
                            : <span className={styles.plain}>Join a league to view team rosters.</span>
                ) : (!ownsRoster && !loadError) || (loading && !ownsRoster) ? (
                    <LoadingState />
                ) : ownsRoster ? (
                    <>
                        {roster.length === 0 && !loadError ? (
                            <EmptyState
                                icon="sports-basketball"
                                message="No players yet"
                                description="This roster fills as the draft and season go on."
                                fullScreen={false}
                                framed
                            />
                        ) : null}
                        {renderSection('Active roster', active, limits?.rosterSize ?? 0, 'Empty roster slot')}
                        {renderSection('Injured reserve', ir, limits?.irSlots ?? 0, 'Empty IR slot')}
                        {renderSection('Taxi squad', taxi, limits?.taxiSlots ?? 0, 'Empty taxi slot', 'taxi')}
                        {renderPicksSection()}
                    </>
                ) : null}
                </DeferredContent>
            </ScrollArea>
        </Page>
    )
}
