import { ItemSeparator } from '@/components/ItemSeparator'
import { Badge } from '@/components/ui/Badge'
import { PressButton } from '@/components/Motion'
import { useDraftActivity } from '@/components/league/draft-room/useDraftActivity'
import { useRouter } from '@/lib/navigation'
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { useLeagueContext } from '@/contexts/league-context'
import { getPlayoffBracket, PlayoffBracket, BracketMatchup } from '@/lib/bracket'
import { ScreenStatusScrollView as ScrollView } from '@/components/ui/ScreenStatusOverlay'
import { EmptyState } from '@/components/EmptyState'
import { projectPlayoffs, type ProjectedMatchup } from '@/lib/playoff-projection'
import type { StandingRow } from '@/lib/scoring'
import { ErrorBanner, LoadingState, usePageMetrics } from '@/components/ui'
import { Card } from '@/components/ui/Card'
import { SectionBand } from '@/components/ui/SectionBand'
import { readPersistentCache, writePersistentCache } from '@/lib/persistent-cache'
import { cachedScreenView, subscribeScreenView } from '@/lib/cache/screen-cache'
import { screenScope } from '@/lib/cache/screen-scope'
import { useLeagueDay } from '@/hooks/use-league-day'
import { leagueTimezone } from '@/lib/league-timezones'
import { leagueChangeAffects, leagueResourceAffects, listenForLeagueChanges } from '@/lib/league-changes'
import { sessionGeneration, sessionOwner } from '@/lib/session-cache-registry'
import { formatPoints } from '@/lib/format'
import { colors, layout, spacing } from '@/constants/tokens'
import { cx } from '@/lib/cx'
import styles from './LeaguePlayoffs.module.css'

const CONTENT = { paddingTop: spacing.md, paddingBottom: spacing.md, width: '100%', alignSelf: 'center' } as const
const BOARD_CARD = { width: '100%', maxWidth: layout.formMaxWidth + 2 * layout.pagePadX.regular, alignSelf: 'center', overflow: 'hidden' } as const

type Round = { key: string; label: string; matchups: (BracketMatchup | ProjectedMatchup)[] }
type LoadStatus = 'loading' | 'ready' | 'error'

function isActualMatchup(matchup: BracketMatchup | ProjectedMatchup): matchup is BracketMatchup {
    return !('home' in matchup)
}

function roundWeeks(round: Round) {
    const actual = round.matchups.find(isActualMatchup)
    if (!actual) return null
    const endWeek = actual.endWeekNumber ?? actual.weekNumber
    return endWeek === actual.weekNumber ? `Week ${actual.weekNumber}` : `Weeks ${actual.weekNumber}–${endWeek}`
}

function roundStatus(round: Round): { label: string; color: string; textColor: string } {
    const actual = round.matchups.filter(isActualMatchup)
    if (!actual.length) return { label: 'Upcoming', color: colors.bgMuted, textColor: colors.textPlaceholder }
    if (actual.every(matchup => matchup.isFinalized)) return { label: 'Final', color: colors.bgMuted, textColor: colors.textSecondary }
    if (actual.some(matchup => !matchup.isFinalized && matchup.homePoints != null)) {
        return { label: 'Live', color: colors.successSurfaceStrong, textColor: colors.successLive }
    }
    return { label: 'Upcoming', color: colors.bgMuted, textColor: colors.textPlaceholder }
}

function slotName(slot: ProjectedMatchup['home']) {
    return slot.kind === 'seed'
        ? `${slot.team.seed}. ${slot.team.teamName}${slot.team.tied ? ' (tied)' : ''}`
        : slot.kind === 'winner' ? slot.label : 'Bye'
}

type StandingsView = {
    context: {
        memberId: string
        member: { user_id: string }
        leagueId: string
        seasonId: string | null
        season: { id: string; is_current: boolean } | null
    }
    standings: StandingRow[]
}

// Results owns the season and standings even while Settings is the selected tab. A dirty
// snapshot must revoke the answer immediately, not in an effect after a paint.
function useBracketStandings(account: string | undefined, leagueId?: string, memberId?: string) {
    const date = useLeagueDay(leagueTimezone(leagueId))
    const scope = useMemo(() => account && leagueId && memberId
        ? screenScope('league', leagueId, memberId, { tab: 'results', limit: 20, date }, account) : null,
    [account, leagueId, memberId, date])
    const subscribe = useCallback((notify: () => void) => scope ? subscribeScreenView(scope, notify) : () => {}, [scope])
    return useSyncExternalStore(subscribe, () => {
        if (!scope) return undefined
        const entry = cachedScreenView<StandingsView>(scope)
        if (!entry || entry.dirty) return undefined
        const { context } = entry.value
        return context && context.leagueId === leagueId && context.memberId === memberId
            && context.member?.user_id === account && context.season?.is_current && context.season.id === context.seasonId
            ? entry.value : null
    }, () => undefined)
}

type PlayoffProps = {
    standings: StandingRow[]
    playoffEntrants: number | null | undefined
    renderPanel?: ((children: ReactNode, status: LoadStatus) => ReactNode) | null
    retryStandings?: () => void
    online?: boolean
    standingsError?: boolean
}

export function LeaguePlayoffs({ standings, playoffEntrants, renderPanel, retryStandings, online: propOnline, standingsError }: PlayoffProps) {
    const { current, currentLeague, membershipValidated, membershipError, refresh, online: contextOnline } = useLeagueContext()
    const memberId = current?.id
    const leagueId = currentLeague?.id
    const account = sessionOwner()
    const adjacent = renderPanel !== undefined
    const isOffline = contextOnline === false || propOnline === false
    const authorized = membershipValidated && !membershipError && current?.leagues.id === leagueId
    const source = useBracketStandings(adjacent && authorized && account ? account : undefined, leagueId, memberId)
    const seasonId = source?.context.seasonId
    const owner = memberId && leagueId && (!adjacent || seasonId)
        ? JSON.stringify([sessionGeneration(), account, leagueId, memberId, seasonId]) : null
    const { canRead, capture, isCurrent, epoch } = useDraftActivity(owner)
    const [attempt, setAttempt] = useState(0)
    const [invalidation, setInvalidation] = useState(0)
    // Exclude lifecycle epoch and retry attempts so going offline or retrying keeps the loaded board owned.
    const resourceKey = owner ? `${owner}:${invalidation}` : null
    const rows = adjacent ? source?.standings : standings
    // Only the unavailable state can survive a standalone remount. Never restore results or seeds from disk.
    const emptyKey = !adjacent && owner && !rows?.length ? `pancake:bracket-empty:v2:${owner}` : null
    const [resource, setResource] = useState<{
        key: string | null; bracket: PlayoffBracket | null; status: LoadStatus; seasonChanged?: boolean
    }>(() => ({ key: resourceKey, bracket: null, status: emptyKey && readPersistentCache(emptyKey) === true ? 'ready' : 'loading' }))
    const [refreshError, setRefreshError] = useState(false)
    const [refreshing, setRefreshing] = useState(false)
    const requestRef = useRef(0)
    const retryStandingsRef = useRef(retryStandings)
    retryStandingsRef.current = retryStandings
    // Limit automatic season-rollover Standings reloads to one per attempt/lifecycle cycle.
    const rolloverReloadRef = useRef<string | null>(null)
    const owned = resourceKey !== null && resource.key === resourceKey
    const ready = owned && resource.status === 'ready'
    const seasonStale = owned && Boolean(resource.seasonChanged)
    const bracket = ready ? resource.bracket : null
    const unavailable = !ready && (
        isOffline
        || (adjacent && (Boolean(membershipError) || source === null || Boolean(standingsError)))
    )
    const status: LoadStatus = unavailable ? 'error' : owned ? resource.status : 'loading'
    const { padX } = usePageMetrics()
    const projection = useMemo(() => projectPlayoffs(rows,
        leagueId ? { playoffEntrants: playoffEntrants ?? null } : null, bracket),
    [rows, leagueId, playoffEntrants, bracket])

    useEffect(() => {
        if (!leagueId || !seasonId) return
        // Score and season hints can arrive before the refreshed standings are published.
        return listenForLeagueChanges(leagueId, change => {
            if (change.topic === 'score' && leagueChangeAffects(change, { seasonId })
                || change.topic === 'inventory' && leagueResourceAffects(change, ['season'])) setInvalidation(value => value + 1)
        })
    }, [leagueId, seasonId])

    useEffect(() => {
        const requestId = ++requestRef.current
        if (!resourceKey || !leagueId) {
            setRefreshing(false)
            setRefreshError(false)
            setResource(previous => previous.key === null && previous.bracket === null && previous.status === 'loading'
                ? previous : { key: null, bracket: null, status: 'loading' })
            return
        }
        if (!canRead()) {
            setRefreshing(false)
            setRefreshError(false)
            setResource(previous => previous.key === resourceKey
                ? previous : { key: resourceKey, bracket: null, status: 'loading' })
            return
        }
        const generation = capture()
        setRefreshing(true)
        setRefreshError(false)
        setResource(previous => previous.key === resourceKey && previous.status === 'ready'
            ? previous : { key: resourceKey, bracket: null, status: 'loading' })
        async function load(id: string) {
            try {
                const data = await (seasonId ? getPlayoffBracket(id, seasonId) : getPlayoffBracket(id))
                if (requestRef.current === requestId && isCurrent(generation)) {
                    if (emptyKey) writePersistentCache(emptyKey, !data?.rounds?.length && !data?.quarterfinals?.length && !data?.semifinals?.length && !data?.final)
                    setResource({ key: resourceKey, bracket: data, status: 'ready' })
                }
            } catch (e) {
                if (requestRef.current !== requestId || !isCurrent(generation)) return
                console.error(e)
                // Server confirmed a season rollover: drop the old season's games immediately and reload Standings once per cycle.
                const seasonChanged = e instanceof Error && e.message === 'The current season changed.'
                const rolloverCycle = `${resourceKey}:${epoch}:${attempt}`
                setRefreshError(!seasonChanged)
                setResource(previous => !seasonChanged && previous.key === resourceKey && previous.status === 'ready'
                    ? previous : { key: resourceKey, bracket: null, status: 'error', seasonChanged })
                if (seasonChanged && retryStandingsRef.current && rolloverReloadRef.current !== rolloverCycle) {
                    rolloverReloadRef.current = rolloverCycle
                    retryStandingsRef.current()
                }
            } finally {
                if (requestRef.current === requestId && isCurrent(generation)) setRefreshing(false)
            }
        }
        void load(leagueId)
        return () => { requestRef.current += 1 }
    }, [attempt, leagueId, resourceKey, canRead, capture, isCurrent, epoch, emptyKey, rows, source, seasonId])

    if (renderPanel === null) return null
    const rounds: Round[] = projection.kind === 'unavailable' ? [] : projection.rounds.map(round => ({ key: String(round.number), label: round.label, matchups: round.matchups }))
    const showRefreshError = !isOffline && status === 'ready' && (refreshError || Boolean(standingsError))

    const board = (
        <div className={styles.screen}>
                {showRefreshError ? (
                    <ErrorBanner
                        message="Could not refresh the bracket."
                        onRetry={() => {
                            const nextAttempt = attempt + 1
                            if (standingsError) {
                                if (retryStandings) rolloverReloadRef.current = `${resourceKey}:${epoch}:${nextAttempt}`
                                retryStandings?.()
                            }
                            setAttempt(nextAttempt)
                        }}
                    />
                ) : null}
                <div className={styles.body} aria-busy={refreshing}>
                {status === 'loading' ? <LoadingState /> : status === 'error' ? (
                    <EmptyState
                        icon="cloud-off"
                        message="Couldn't load the bracket"
                        description={isOffline ? "You're offline. Reconnect to load Playoffs." : 'Check your connection, then try again.'}
                        actionLabel={isOffline ? undefined : 'Try Again'}
                        onAction={isOffline ? undefined : () => {
                            if (membershipError) void refresh()
                            else {
                                const nextAttempt = attempt + 1
                                if (!source || standingsError || seasonStale) {
                                    if (retryStandings) rolloverReloadRef.current = `${resourceKey}:${epoch}:${nextAttempt}`
                                    retryStandings?.()
                                }
                                setAttempt(nextAttempt)
                            }
                        }}
                    />
                ) : rounds.length === 0 ? (
                    <ScrollView contentContainerStyle={{ ...CONTENT, paddingInline: padX }}>
                        <Card padding="none" elevated="none" style={BOARD_CARD}>
                            <SectionBand label="Playoffs" />
                            <div className={styles.emptyBody}>
                                <span className={styles.rowTitle}>Playoff projection unavailable</span>
                                <span className={styles.meta}>{projection.kind === 'unavailable' ? projection.reason : ''}</span>
                            </div>
                        </Card>
                    </ScrollView>
                ) : (
                    <ScrollView contentContainerStyle={{ ...CONTENT, paddingInline: padX }}>
                        <Card padding="none" elevated="none" style={BOARD_CARD}>
                        <SectionBand label="Playoffs" />
                        {projection.kind === 'projected' ? (
                            <div className={styles.notice}>
                                <span className={styles.rowTitle}>Projected bracket — based on current standings</span>
                                <span className={styles.meta}>{`${projection.seeds.length} playoff teams · ${projection.byes.length} first-round byes${projection.byes.length ? ` (${projection.byes.map(team => `seed ${team.seed}`).join(', ')})` : ''}`}</span>
                                {projection.unresolvedTies.map(group => (
                                    <span key={group.seeds[0]} className={styles.meta}>{`Seeds ${group.seeds.join(', ')} tied, decided by tiebreaker.`}</span>
                                ))}
                            </div>
                        ) : null}
                        {bracket?.champion ? (
                            <div className={styles.championRow}>
                                <span className={styles.sectionLabel}>Champion</span>
                                <span className={styles.championName}>{bracket.champion}</span>
                            </div>
                        ) : null}
                        <div className={styles.rounds}>
                            {rounds.map((round) => (
                                <RoundSection key={round.key} round={round} myMemberId={memberId} />
                            ))}
                        </div>
                        </Card>
                    </ScrollView>
                )}
                </div>
        </div>
    )
    return renderPanel ? renderPanel(board, status) : board
}

function RoundSection({ round, myMemberId }: { round: Round; myMemberId?: string }) {
    const weeks = roundWeeks(round)
    const state = roundStatus(round)
    return (
        <div className={styles.round}>
            <SectionBand
                label={weeks ? `${round.label} · ${weeks}` : round.label}
                detail={<Badge size="status" variant="solid" label={state.label} color={state.color} textColor={state.textColor} />}
            />
            <div className={styles.matchups} role="list" aria-label={`${round.label} matchups`}>
                {round.matchups.map((matchup, index) => (
                    <Fragment key={matchup.id}>
                        {index > 0 ? <ItemSeparator /> : null}
                        {isActualMatchup(matchup) ? (
                            <div className={styles.round} role="listitem">
                                <ActualMatchupRow matchup={matchup} myMemberId={myMemberId} />
                            </div>
                        ) : <ProjectedMatchupRow matchup={matchup} />}
                    </Fragment>
                ))}
            </div>
        </div>
    )
}

function ActualMatchupRow({ matchup, myMemberId }: { matchup: BracketMatchup; myMemberId?: string }) {
    const router = useRouter()
    const homeWon = matchup.isFinalized && matchup.winnerId === matchup.homeId
    const awayWon = matchup.isFinalized && matchup.winnerId === matchup.awayId
    const played = matchup.homePoints != null && matchup.awayPoints != null
    const label = `Open ${matchup.homeName} versus ${matchup.awayName}`
    const id = `playoff-game-${matchup.id}`
    // Matchup unmounts League. Only a keyboard return to this history entry should refocus the game.
    useLayoutEffect(() => {
        if (window.history?.state?.returnPlayoffGame !== id) return
        window.history.replaceState({ ...window.history.state, returnPlayoffGame: null }, '')
        if (document.activeElement === document.body) document.getElementById(id)?.focus()
    }, [id])
    return (
        <PressButton
            id={id}
            className={styles.matchupRow}
            onClick={event => {
                if (event.detail === 0) window.history?.replaceState({ ...window.history.state, returnPlayoffGame: id }, '')
                router.push(`/matchup?matchupId=${matchup.id}`)
            }}
            aria-label={label}
        >
            <span className={cx(styles.homeName, homeWon && styles.won, awayWon && styles.lost, matchup.homeId === myMemberId && !homeWon && !awayWon && styles.me)}>{matchup.homeName}</span>
            <span className={styles.versus}>vs</span>
            <span className={cx(styles.awayName, awayWon && styles.won, homeWon && styles.lost, matchup.awayId === myMemberId && !homeWon && !awayWon && styles.me)}>{matchup.awayName}</span>
            {played ? <span className={cx(styles.score, homeWon && styles.scoreWon)}>{`${formatPoints(matchup.homePoints ?? 0)} – ${formatPoints(matchup.awayPoints ?? 0)}`}</span> : null}
        </PressButton>
    )
}

function ProjectedMatchupRow({ matchup }: { matchup: ProjectedMatchup }) {
    return (
        <div className={styles.matchupRow} role="listitem" aria-label={`${slotName(matchup.home)} versus ${slotName(matchup.away)}`}>
            <span className={styles.homeName}>{slotName(matchup.home)}</span>
            <span className={styles.versus}>vs</span>
            <span className={styles.awayName}>{slotName(matchup.away)}</span>
        </div>
    )
}
