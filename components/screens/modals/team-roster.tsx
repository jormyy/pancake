import { readScreenView } from '@/lib/cache/screen-cache'
import { screenScope } from '@/lib/cache/screen-scope'
import { rosterViewData, type RosterView } from '@/lib/cache/view-types'
import { DeferredContent } from '@/components/ui/DeferredContent'
import { readPersistentCache, writePersistentCache } from '@/lib/persistent-cache'
import { useDraftActivity as useModalActivity } from '@/components/league/draft-room/useDraftActivity'
import {
    View,
    Text,
    ScrollView,
    StyleSheet,
} from 'react-native'
import { useLocalSearchParams, useRouter } from '@/lib/navigation'
import { useEffect, useMemo, useState } from 'react'
import { useLeagueContext } from '@/contexts/league-context'
import { countLabel } from '@/lib/format'
import { isTradingClosed } from '@/lib/league'
import { leaguePickSlotsChanged, leagueResourceAffects, listenForLeagueChanges } from '@/lib/league-changes'
import { pickSlotNumber } from '@/lib/picks'
import { RosterPlayer } from '@/lib/roster'
import { compareRosterBySlot } from '@/lib/roster-slots'
import { EMPTY_AVG_MAP, EMPTY_STATS_MAP, type RosterAverage, type RosterStatsMaps } from '@/lib/roster-stats'
import type { TradePickItem } from '@/lib/trades'
import { EmptyState } from '@/components/EmptyState'
import { ReadOnlyRosterPlayerItem, RosterPickItem, RosterSectionBand } from '@/components/roster/RosterItems'
import { Button, ErrorBanner, LoadingState, Page, PageHeader, usePageMetrics } from '@/components/ui'
import { colors, controlSize, layout, radii, spacing, textStyles } from '@/constants/tokens'
import { useGoBack } from '@/components/ui/useGoBack'
import { partitionRoster, rosterLimits } from '@/lib/roster-capacity'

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
    const { current, currentLeague, membershipStatus, refresh } = useLeagueContext()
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
    const canProposeTrade = !!scope && memberId !== current?.id && !isTradingClosed(currentLeague)
    const viewedTeamName = teamName ?? (memberId === current?.id ? current?.team_name : undefined) ?? ''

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
        if (!memberId || !leagueId || !scope) {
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
            const view = rosterViewData(await readScreenView<RosterView>(screenScope('roster', leagueId, current!.id, { targetMemberId: memberId })))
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
            setResource({ scope, roster: nextRoster, picks: nextPicks, stats })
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
    }, [current, memberId, leagueId, scope, attempt, canRead, capture, isCurrent, epoch])

    const partitioned = useMemo(() => partitionRoster(roster), [roster])
    const active = useMemo(() => [...partitioned.active].sort(compareRosterBySlot), [partitioned])
    const ir = useMemo(() => [...partitioned.ir].sort(compareRosterBySlot), [partitioned])
    const taxi = useMemo(() => [...partitioned.taxi].sort(compareRosterBySlot), [partitioned])
    const sortedPicks = useMemo(() => (picks ? [...picks].sort(compareRosterPicks) : null), [picks])

    const renderSection = (label: string, items: RosterPlayer[], capacity: number, empty: string, tone?: 'taxi') => {
        const size = Math.max(items.length, capacity)
        if (size === 0) return null
        return (
            <View style={styles.card}>
                <RosterSectionBand label={label} tone={tone} />
                {items.map((item, index) => (
                    <View key={item.id} style={index < size - 1 ? styles.rowDivider : undefined}>
                        <ReadOnlyRosterPlayerItem
                            item={item}
                            avgFpts={avgMap.get(item.players.id)}
                            avgMinutes={avgStatsMap.get(item.players.id)?.avg_minutes_played}
                            onPress={() => push({ pathname: '/player/[id]', params: { id: item.players.id } })}
                        />
                    </View>
                ))}
                {Array.from({ length: Math.max(0, capacity - items.length) }, (_, index) => (
                    <View key={`empty-${index}`} style={[styles.emptySlot, items.length + index < size - 1 && styles.rowDivider]}>
                        <Text style={styles.emptySlotText}>{empty}</Text>
                    </View>
                ))}
            </View>
        )
    }

    const renderPicksSection = () => {
        if (sortedPicks === null) return null
        return (
            <View style={styles.card}>
                <RosterSectionBand
                    label="Draft picks"
                    detail={<Text style={styles.bandHint} numberOfLines={1}>{countLabel(sortedPicks.length, 'pick')}</Text>}
                />
                {sortedPicks.length > 0 ? sortedPicks.map((pick, index) => (
                    <View key={pick.pickId} style={index < sortedPicks.length - 1 ? styles.rowDivider : undefined}>
                        <RosterPickItem pick={pick} myTeamName={viewedTeamName} />
                    </View>
                )) : (
                    <View style={styles.emptySlot}>
                        <Text style={styles.emptySlotText}>No draft picks</Text>
                    </View>
                )}
            </View>
        )
    }

    return (
        <Page title={teamName ?? 'Team roster'}>
            <PageHeader
                title={teamName ?? 'Team roster'}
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
                        onPress={() => push({ pathname: '/(modals)/propose-trade', params: { recipientMemberId: memberId } })}
                        accessibilityLabel={`Propose trade with ${teamName ?? 'this team'}`}
                    />
                ) : null}
            />

            <ScrollView
                style={styles.list}
                aria-busy={loading}
                accessibilityState={{ busy: loading }}
                contentContainerStyle={[styles.listContent, { paddingHorizontal: padX }]}
            >
                {loadError ? <ErrorBanner message={loadError} onRetry={() => setAttempt((value) => value + 1)} /> : null}
                <DeferredContent style={styles.sections} ready={ownsRoster || Boolean(loadError) || !memberId || !scope}>
                {!memberId ? (
                    <Text>Choose a team to view its roster.</Text>
                ) : !scope ? (
                    membershipStatus === 'loading' ? <LoadingState />
                        : membershipStatus === 'unavailable'
                            ? <ErrorBanner message="League access is unavailable. Tap to retry." onRetry={() => { void refresh() }} />
                            : <Text>Join a league to view team rosters.</Text>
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
            </ScrollView>
        </Page>
    )
}

export { ScreenErrorFallback as ErrorBoundary } from '@/components/ScreenErrorFallback'

const styles = StyleSheet.create({

    list: { flex: 1 },
    listContent: { width: '100%', maxWidth: layout.statLineupMaxWidth, alignSelf: 'center', paddingVertical: spacing.md, gap: spacing.md },
    sections: { gap: spacing.md },
    card: {
        backgroundColor: colors.bgCard,
        borderWidth: 1,
        borderColor: colors.borderLight,
        borderRadius: radii.xl,
        borderCurve: 'continuous' as const,
        overflow: 'hidden',
    },
    bandHint: { ...textStyles.meta, color: colors.info },
    rowDivider: { borderBottomWidth: 1, borderBottomColor: colors.separator },
    emptySlot: {
        minHeight: controlSize.minTouch,
        justifyContent: 'center',
        paddingHorizontal: spacing.lg,
    },
    emptySlotText: { ...textStyles.meta, color: colors.textPlaceholder, fontStyle: 'italic' },
})
