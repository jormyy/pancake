import { readAssetLocks } from '@/lib/locked-assets'
import { useFacts } from '@/hooks/use-facts'
import { useSending } from '@/hooks/use-sending'
import { isSending } from '@/lib/sending'
import { useScope } from '@/hooks/use-scope'
import { useScreenView } from '@/hooks/use-screen-view'
import { cachedScreenView, invalidateScreenView } from '@/lib/cache/screen-cache'
import { screenScope } from '@/lib/cache/screen-scope'
import type { PlayerView, RosterView } from '@/lib/cache/view-types'
import {
    hasConfirmedClaim,
    hasUncheckedExternalClaims,
    isPickupViewFreshForClaims,
    listenForMemberClaimsChanges,
    markExternalClaimsVerified,
    markPickupViewFreshForClaims,
    memberClaimsRevision,
    memberExternalClaimsRevision,
    memberLocalClaimsRevision,
    reconcileConfirmedClaim,
} from '@/lib/claim-updates'
import { leagueVersionSnapshot } from '@/lib/league-version'
import { currentSeasonYear } from '@/lib/shared/season'
import { GameLogTable } from '@/components/player/GameLogTable'
import { PlayerHeader, PlayerSummaryRow, playerAvailability, playerBioLine, taxiGamesLabel, type PlayerHeaderAction } from '@/components/player/PlayerHeader'
import { SeasonSelector } from '@/components/player/SeasonSelector'
import { StatsOverview } from '@/components/player/StatsOverview'
import { readPlayerHeader } from '@/components/player/navigation'
import { TransactionHistory } from '@/components/player/TransactionHistory'
import { breakpoints, controlSize, spacing } from '@/constants/tokens'
import { cx } from '@/lib/cx'
import { ScrollArea } from '@/components/ui/ScrollArea'
import styles from './[id].module.css'
import { BackButton, Page, usePageMetrics } from '@/components/ui'
import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { SectionBand } from '@/components/ui/SectionBand'
import { useLeagueContext } from '@/contexts/league-context'
import { useLeagueTimezone } from '@/hooks/use-league-timezone'
import { PlayerEligibilityContext } from '@/contexts/player-eligibility-context'
import { useOnlineStatus } from '@/hooks/use-online-status'
import { usePlayerScreenData } from '@/hooks/use-player-screen-data'
import { useQuickAdd, type PickupClaimSelection } from '@/hooks/use-quick-add'
import { useAuth } from '@/hooks/use-auth'
import { useSavedPlayers } from '@/hooks/use-saved-players'
import { useSessionGeneration } from '@/hooks/use-session-generation'
import { QuickAddModals } from '@/components/QuickAddModals'
import wingspans from '@/lib/nba-wingspans.json'
import { partitionRoster, rosterLimits } from '@/lib/roster-capacity'
import { activeRosterOverflow } from '@/lib/roster-overflow'
import { sessionOwner } from '@/lib/session-cache-registry'
import { dropPlayer, type RosterOccupancy, type PlayerRosterStatus } from '@/lib/roster'
import { loadPickupState } from '@/lib/roster-add-flow'
import { confirmAction } from '@/lib/alert'
import { decide, ROSTER_CHANGED } from '@/lib/decision'
import { getErrorMessage } from '@/lib/shared/errors'
import { type MemberTransactionState } from '@/lib/league'
import { useLocalSearchParams, useRouter } from '@/lib/navigation'
import { useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useGoBack } from '@/components/ui/useGoBack'
import { formatLeagueDate } from '@/lib/timezone'

const WINGSPANS: Readonly<Record<string, string | undefined>> = wingspans
const TWO_COLUMN_MIN = breakpoints.desktop

const CARD = { overflow: 'clip' } as const
const BAND = { minHeight: controlSize.minTouch, paddingBlock: spacing.none, flexWrap: 'wrap', alignContent: 'center' } as const
const LABEL = { whiteSpace: 'normal', overflowWrap: 'anywhere', flexBasis: 'max-content' } as const
const FILL = { flex: 1, minHeight: 0 }

export default function PlayerDetailScreen() {
    const { id, playerHeader, pickupHint } = useLocalSearchParams<{ id: string; playerHeader?: string; pickupHint?: string }>()
    const tappedPlayer = useMemo(() => readPlayerHeader(id, playerHeader), [id, playerHeader])
    const { current, currentLeague, membershipValidated } = useLeagueContext()
    const timezone = useLeagueTimezone()
    const taxiSlots = useContext(PlayerEligibilityContext)
    const online = useOnlineStatus()
    const { user } = useAuth()
    const router = useRouter()
    const { push } = router
    const { padX, usableWidth, compact } = usePageMetrics()
    const twoColumn = usableWidth >= TWO_COLUMN_MIN
    const goBack = useGoBack('/players')

    const sessionGen = useSessionGeneration()
    const accountId = sessionOwner()
    const lockView = useScreenView<RosterView>(membershipValidated && current && currentLeague && accountId
        ? screenScope('roster', currentLeague.id, current.id, {}, accountId) : null)
    const locks = readAssetLocks(lockView.data?.roster.find(row => row.players.id === id))
    const memberId = current?.id
    const leagueId = currentLeague?.id ?? null
    const savedPlayers = useSavedPlayers({
        accountId: user?.id,
        leagueId,
        memberId,
        enabled: membershipValidated && !!user && !!current?.id && !!leagueId,
        online,
    })
    const { toggleSave } = savedPlayers
    const toggleSavePlayer = useCallback(() => { void toggleSave(id) }, [toggleSave, id])
    const claimsRevision = useSyncExternalStore(
        useCallback(listener => memberId ? listenForMemberClaimsChanges(memberId, listener) : () => {}, [memberId]),
        useCallback(() => memberId ? memberClaimsRevision(memberId) : 0, [memberId]),
        () => 0,
    )
    const ownerIdentity = current?.id && leagueId ? JSON.stringify([accountId, sessionGen, current.id, leagueId, id]) : null
    const localClaimsRev = memberId ? memberLocalClaimsRevision(memberId) : 0
    const renderedOwnerRef = useRef(ownerIdentity)
    const activeOwnerRef = useRef(ownerIdentity)
    const generationRef = useRef(0)
    const primedLocalRevRef = useRef(localClaimsRev)
    activeOwnerRef.current = ownerIdentity
    if (renderedOwnerRef.current !== ownerIdentity) {
        renderedOwnerRef.current = ownerIdentity
        generationRef.current += 1
        primedLocalRevRef.current = localClaimsRev
    }

    const {
        player: loadedPlayer, loading, canRead, readEpoch, isCurrentRead, rosterRevision, includesLive, view: overview,
        playerError,
        availableSeasons, selectedSeason, handleSeasonSelect, retrySeason,
        seasonAverages, seasonLoading, seasonError, gameLogLoading, gameLogError,
        gameLog, hasMoreGames, loadMoreGames,
        fantasyPointsMap, avgFantasyPoints,
        transactions, transactionsError, opened, toggleSection, news, newsLoading, newsError, historyLoading, retryGames, retryNews, retryHistory,
    } = usePlayerScreenData(id, leagueId, { ownerKey: current?.id ? JSON.stringify([accountId, current.id]) : undefined, authorized: membershipValidated, scoringSettings: currentLeague?.scoring_settings })

    const isCurrent = useCallback((generation: number, identity: string | null) =>
        generationRef.current === generation && activeOwnerRef.current === identity && isCurrentRead(readEpoch), [isCurrentRead, readEpoch])

    const confirmedClaim = useSyncExternalStore(
        useCallback(listener => memberId ? listenForMemberClaimsChanges(memberId, listener) : () => {}, [memberId]),
        useCallback(() => Boolean(membershipValidated && memberId && hasConfirmedClaim(memberId, id)), [membershipValidated, memberId, id]),
        () => false,
    )
    const cachedPickupStatus = overview?.pickup?.status
    // Reuse a confirmed claim on return so Claim never paints before the version check finishes.
    const confirmedClaimStatus: PlayerRosterStatus | null = confirmedClaim
        && (cachedPickupStatus?.status === 'free_agent' || cachedPickupStatus?.status === 'on_waivers')
        ? cachedPickupStatus : null

    const [rosterStatusResource, setRosterStatusResource] = useState<{
        ownerIdentity: string | null
        claimPending?: boolean
        status: PlayerRosterStatus | null
        error: string | null
    }>(() => confirmedClaimStatus
        ? { ownerIdentity, status: confirmedClaimStatus, claimPending: true, error: null }
        : { ownerIdentity, status: null, error: null })
    const ownsRosterStatus = rosterStatusResource.ownerIdentity === ownerIdentity
    const rosterStatus = ownsRosterStatus ? rosterStatusResource.status : confirmedClaimStatus
    const rosterStatusError = ownsRosterStatus ? rosterStatusResource.error : null
    const claimPending = ownsRosterStatus && rosterStatusResource.status !== null
        ? Boolean(rosterStatusResource.claimPending || (confirmedClaim && (rosterStatusResource.status.status === 'free_agent' || rosterStatusResource.status.status === 'on_waivers')))
        : Boolean(confirmedClaimStatus)

    const [pickupStateResource, setPickupStateResource] = useState<{
        ownerIdentity: string | null
        transactionState: MemberTransactionState | null
        roster?: RosterOccupancy[]
    }>({ ownerIdentity, transactionState: null })
    const pickupState = pickupStateResource.ownerIdentity === ownerIdentity ? pickupStateResource.transactionState : null
    // Hiding the app ends a read, not approval for the same mounted profile and roster entry.
    const facts = useFacts({ member: current?.id, league: leagueId, [`player:${id}`]: rosterStatus && (rosterStatus.status === 'mine' ? rosterStatus.rosterPlayerId : 'none') })
    const dropScope = useScope(ownerIdentity, membershipValidated, rosterStatus?.status === 'mine' ? rosterStatus.rosterPlayerId : null)

    useEffect(() => {
        generationRef.current += 1
    }, [ownerIdentity])

    const statusRequest = useRef<{ epoch: string; queued: boolean; waiting: (() => void)[] } | null>(null)
    const lastStatusSignal = useRef<string | null>(null)
    const invalidatedForLocalRev = useRef<string | null>(null)
    const loadRosterStatus = useCallback(async function readStatus(): Promise<void> {
        if (!canRead()) return
        const generation = generationRef.current
        const requestedOwner = ownerIdentity
        if (!memberId || !leagueId || !requestedOwner) return
        const running = statusRequest.current
        if (running?.epoch === readEpoch) {
            running.queued = true
            return new Promise(done => { running.waiting.push(done) })
        }
        const request = { epoch: readEpoch, queued: false, waiting: [] as (() => void)[] }
        statusRequest.current = request
        try {
            const startClaimRev = memberClaimsRevision(memberId)
            const startLocalRev = memberLocalClaimsRevision(memberId)
            const startExternalRev = memberExternalClaimsRevision(memberId)
            const playerScope = accountId
                ? screenScope('player', leagueId, memberId, { playerId: id, seasonYear: currentSeasonYear(), section: 'overview' }, accountId)
                : null
            const cached = playerScope ? cachedScreenView<PlayerView>(playerScope) : undefined
            const staleForLocalClaims = startLocalRev > 0
                && (!cached || cached.dirty || !isPickupViewFreshForClaims(cached.value, memberId, startLocalRev))
            const unverifiedDiskCache = Boolean(
                cached && !cached.dirty && cached.version && cached.version !== '0'
                && (leagueVersionSnapshot(leagueId).version === '0' || leagueVersionSnapshot(leagueId).needsVerification === true),
            )
            const staleForExternalClaims = Boolean(cached && !cached.dirty && hasUncheckedExternalClaims(memberId, startExternalRev))
            const force = staleForLocalClaims
            const invalidateKey = `${requestedOwner}:${startLocalRev}`
            // Invalidate cached or pre-write in-flight reads before fetching so a stale reply cannot overwrite post-claim state.
            if (force && online && playerScope && (cached || startLocalRev > primedLocalRevRef.current) && invalidatedForLocalRev.current !== invalidateKey) {
                invalidatedForLocalRev.current = invalidateKey
                invalidateScreenView(playerScope)
            }
            const { status, transactionState, claimPending: nextClaimPending, roster } = await loadPickupState(
                id, memberId, leagueId, () => isCurrent(generation, requestedOwner), pickupHint === '1',
                force ? { force: true } : unverifiedDiskCache || staleForExternalClaims ? { checkVersion: true } : undefined,
            )
            if (isCurrent(generation, requestedOwner)) {
                if (memberClaimsRevision(memberId) !== startClaimRev) {
                    const nextLocalRev = memberLocalClaimsRevision(memberId)
                    if (playerScope && nextLocalRev !== startLocalRev) {
                        invalidatedForLocalRev.current = `${requestedOwner}:${nextLocalRev}`
                        invalidateScreenView(playerScope)
                    }
                    request.queued = true
                    return
                }
                const stillOnline = online && (typeof navigator === 'undefined' || navigator.onLine !== false)
                if (stillOnline) {
                    const freshCached = playerScope ? cachedScreenView<PlayerView>(playerScope) : undefined
                    if (startLocalRev > 0 && freshCached && !freshCached.dirty) markPickupViewFreshForClaims(freshCached.value, memberId, startLocalRev)
                    if (cached && !force && startExternalRev > 0) markExternalClaimsVerified(memberId, startExternalRev)
                    reconcileConfirmedClaim(memberId, id, startLocalRev)
                }
                setRosterStatusResource({ ownerIdentity: requestedOwner, status, claimPending: nextClaimPending, error: null })
                setPickupStateResource({ ownerIdentity: requestedOwner, transactionState, roster })
            }
        } catch (e) {
            if (isCurrent(generation, requestedOwner)) {
                setRosterStatusResource(previous => previous.ownerIdentity === requestedOwner
                    ? { ...previous, error: getErrorMessage(e) }
                    : { ownerIdentity: requestedOwner, status: null, error: getErrorMessage(e) })
            }
        } finally {
            if (statusRequest.current === request) {
                statusRequest.current = null
                if (request.queued && isCurrent(generation, requestedOwner)) await readStatus()
            }
            for (const done of request.waiting) done()
        }
    }, [memberId, id, leagueId, ownerIdentity, accountId, online, canRead, readEpoch, isCurrent, pickupHint])

    useEffect(() => {
        if (!confirmedClaim || !ownerIdentity) return
        setRosterStatusResource(previous => {
            if (previous.ownerIdentity === ownerIdentity) {
                if (previous.claimPending) return previous
                if (previous.status?.status === 'free_agent' || previous.status?.status === 'on_waivers') {
                    return { ...previous, claimPending: true }
                }
            }
            if (confirmedClaimStatus) {
                return { ownerIdentity, status: confirmedClaimStatus, claimPending: true, error: null }
            }
            return previous
        })
    }, [confirmedClaim, confirmedClaimStatus, ownerIdentity])

    useEffect(() => {
        if (!canRead()) return
        // Several roster changes can share one queued season refresh and therefore one version.
        const signal = JSON.stringify([ownerIdentity, online, rosterRevision, claimsRevision, overview?.pickup?.status, overview?.pickup?.claimPending])
        if (rosterStatus && lastStatusSignal.current === signal) return
        lastStatusSignal.current = signal
        void loadRosterStatus()
    }, [loadRosterStatus, online, rosterRevision, claimsRevision, overview?.pickup, canRead, ownerIdentity, rosterStatus])
    const actionsReady = membershipValidated && online && rosterStatus !== null && canRead()
    const openClaim = useCallback((_player: unknown, selection?: PickupClaimSelection) => {
        if (selection) push({ pathname: '/(modals)/claim-player', params: { playerId: id, ...selection } })
        else push(`/(modals)/claim-player?playerId=${id}`)
    }, [push, id])
    const limits = useMemo(() => rosterLimits(currentLeague), [currentLeague])
    const quickAdd = useQuickAdd({
        memberId: current?.id,
        leagueId,
        onChanged: loadRosterStatus,
        transactionState: pickupState,
        limits,
        onClaimInstead: openClaim,
    })

    const { target: changing, free, run: send } = useSending(memberId ? `roster:${memberId}` : null, () => {
        if (accountId && leagueId && memberId) invalidateScreenView(screenScope('player', leagueId, memberId, { playerId: id, seasonYear: currentSeasonYear(), section: 'overview' }, accountId))
        return loadRosterStatus()
    })
    const dropping = rosterStatus?.status === 'mine' && isSending(changing, rosterStatus.rosterPlayerId)

    function handleDrop() {
        if (!actionsReady || rosterStatus?.status !== 'mine') return
        const rosterPlayerId = rosterStatus.rosterPlayerId
        const ticket = dropScope.latest()
        const decision = decide(`drop ${player.display_name}`, facts.ticket())
        const rows = pickupStateResource.ownerIdentity === ownerIdentity ? pickupStateResource.roster : null
        // A roster that has not loaded may be over its limit, and then this drop makes room too.
        const place = !rows || !limits || activeRosterOverflow(partitionRoster(rows).active.length, limits.rosterSize) > 0
        if (!free(decision, rosterPlayerId, { place })) return
        const held = facts.ticket(`player:${id}`)
        confirmAction(
            `Drop ${player.display_name}?`,
            'They will stay on waivers until the first league-local midnight after 48 hours.',
            () => send(decision, rosterPlayerId, async write => {
                if (!decision.stands()) return
                if (!held.same()) { decision.stop(ROSTER_CHANGED); return }
                try {
                    await write(() => dropPlayer(rosterPlayerId))
                    ticket.commit(() => router.dismissTo('/(tabs)/roster'))
                } catch (e) {
                    decision.fail(e, ticket.live())
                }
            }, { place }),
            'Drop',
        )
    }

    // The overview can finish before the games. Carry the measured space across both reads, never the old stats.
    const gameGrid = useRef<HTMLDivElement>(null)
    const [switching, setSwitching] = useState<{
        owner: string | null; year: number; profile: typeof loadedPlayer; seasons: number[]
        gridHeight?: number; empty: boolean; toggle: boolean
    } | null>(null)
    const transition = membershipValidated && ownerIdentity && switching?.owner === ownerIdentity && switching.year === selectedSeason ? switching : null
    const pending = !loadedPlayer && (loading || playerError) ? transition : null
    const profile = loadedPlayer ?? pending?.profile ?? null
    const seasons = pending?.seasons ?? availableSeasons
    const player = profile ?? tappedPlayer ?? {
        id, display_name: 'Player', first_name: null, last_name: null, nba_team: null,
        position: null, eligible_positions: [], jersey_number: null, injury_status: null,
        dynasty_rank: null, dynasty_rank_source: null, dynasty_rank_fetched_at: null,
        birthdate: null, headshot_url: null, nba_id: null, years_exp: null, status: null,
        career_regular_season_games: null, height_inches: null,
    }
    const showFantasy = leagueId != null
    const showTransactions = leagueId != null
    const claimViewReady = membershipValidated && online && canRead()
    const action: PlayerHeaderAction | null = !rosterStatus && confirmedClaim ? {
        label: 'View claim',
        onClick: () => { if (claimViewReady) router.dismissTo('/players?section=waivers') },
        disabled: !claimViewReady, busy: false,
    } : !rosterStatus && rosterStatusError ? {
        label: 'Retry', onClick: () => { void loadRosterStatus() }, disabled: !membershipValidated || !online, busy: false,
    } : rosterStatus?.status === 'free_agent' || rosterStatus?.status === 'on_waivers' ? {
        label: claimPending ? 'View claim' : 'Claim',
        onClick: () => { if (actionsReady) { if (claimPending) router.dismissTo('/players?section=waivers'); else void quickAdd.handleClaim(player) } },
        disabled: !actionsReady, busy: quickAdd.isAdding(id),
    } : rosterStatus?.status === 'mine' ? {
        label: 'Lineup', onClick: () => push(`/(modals)/lineup?playerId=${encodeURIComponent(id)}`),
        disabled: !actionsReady, busy: false,
    } : rosterStatus?.status === 'taken' ? {
        label: 'Trade', onClick: () => { if (actionsReady) push(`/(modals)/propose-trade?requestPlayerId=${encodeURIComponent(id)}`) },
        disabled: !actionsReady, busy: false,
    } : null
    const bookmarkReady = membershipValidated && online && loadedPlayer?.id === id && !playerError && savedPlayers.verified
    // The adjacent action sets the bookmark's hit position. Don't offer a moving or unverified target.
    const showBookmark = !!leagueId && !!memberId && (!online || !!savedPlayers.error || !!playerError || (bookmarkReady && action !== null))
    const dataWarnings = [
        playerError ? 'Player details could not refresh.' : null,
        rosterStatusError ? 'Roster status could not refresh.' : null,
        seasonError && seasonError !== gameLogError ? 'Season stats could not refresh.' : null,
        transactionsError ? 'Transaction history could not refresh.' : null,
    ].filter((message): message is string => message != null)

    const injuryDetails = profile?.injury_status && (profile.injury_reason || profile.injury_expected_return)
        ? [profile.injury_status, profile.injury_reason, profile.injury_expected_return].filter(Boolean).join(' · ') : null
    const bioLine = playerBioLine(player)
    const wingspan = player.nba_id ? WINGSPANS[player.nba_id] : null
    const onTaxi = (rosterStatus?.status === 'mine' || rosterStatus?.status === 'taken') && rosterStatus.isOnTaxi === true
    const infoLine = taxiGamesLabel(player.years_exp, player.career_regular_season_games, onTaxi, taxiSlots)
    const previewCount = compact ? 10 : 12
    const loadingGames = gameLogLoading || (loading && !gameLog.length)
    const loadingGrid = loadingGames && !gameLog.length ? transition : null
    const showGameToggle = gameLog.length > previewCount || loadingGrid?.toggle === true
    const gameLogEmpty = !loadingGames && !gameLogError && gameLog.length === 0
    const loadingFromEmpty = loadingGrid?.empty === true
    const seasonControl = seasons.length > 1 ? (
        <SeasonSelector
            seasons={seasons}
            selectedSeason={selectedSeason}
            onSelect={year => {
                setSwitching({
                    owner: ownerIdentity, year, profile, seasons,
                    gridHeight: gameGrid.current?.getBoundingClientRect().height,
                    empty: gameLogEmpty || loadingFromEmpty, toggle: showGameToggle,
                })
                handleSeasonSelect(year)
            }}
        />
    ) : seasons.length === 1 ? (
        <span className={styles.season}>{selectedSeason - 1}–{String(selectedSeason).slice(2)}</span>
    ) : null
    const bandToggle = (label: string, section: 'games' | 'news' | 'history') => (
        <button type="button" aria-label={label} aria-expanded={opened[section] === true}
            disabled={section === 'games' && !!loadingGrid}
            onClick={() => toggleSection(section)} className={section === 'games' ? styles.bandAction : styles.fold}>
            {section !== 'games' && <span aria-hidden className={styles.foldLabel}>{label}</span>}
            <span className={styles.bandLink}>{section === 'games' ? (opened.games === true ? 'Show fewer' : 'Show all') : opened[section] === true ? 'Hide' : 'Show'}</span>
        </button>
    )
    const availability = playerAvailability(rosterStatus, current?.team_name)
    const hasSummary = player.birthdate || player.years_exp != null || player.dynasty_rank != null
    const infoCard = availability.label || hasSummary || infoLine || bioLine || wingspan || injuryDetails || loading ? (
        <Card padding="none" elevated="none" style={CARD}>
            <div className={cx(styles.bio, loading && !profile && styles.loadingBio)} role="group" aria-label="Player info">
                {availability.label ? <span className={styles.availability} style={{ color: availability.tone }} data-testid="player-availability">{availability.label}</span> : null}
                <PlayerSummaryRow player={player} />
                {infoLine ? <span className={styles.infoLine} data-testid="player-info-line">{infoLine}</span> : null}
                {bioLine ? <span className={styles.bioLine} data-testid="player-bio-line">{bioLine}</span> : null}
                {typeof wingspan === 'string' ? <span className={styles.bioLine}>Wingspan {wingspan} (NBA.com combine)</span> : null}
                {injuryDetails ? <span className={styles.injury}>{injuryDetails}</span> : null}
            </div>
        </Card>
    ) : null
    const averagesCard = (
        <Card padding="none" elevated="none" style={CARD}>
            <SectionBand label="Season averages" style={BAND} labelStyle={LABEL} detail={includesLive || seasonControl ? (
                <div className={styles.bandDetail}>
                    {includesLive ? <span className={styles.bandHint}>Live</span> : null}
                    {seasonControl}
                </div>
            ) : undefined} />
            <StatsOverview
                averages={seasonAverages}
                seasonYear={selectedSeason}
                avgFantasyPoints={avgFantasyPoints}
                showFantasy={showFantasy}
                columns={compact || twoColumn ? 5 : 10}
                loading={seasonLoading}
                embedded
            />
        </Card>
    )
    const gameLogCard = (
        <Card padding="none" elevated="none" style={CARD}>
            <SectionBand label="Game log" decorative style={BAND} labelStyle={LABEL}
                detail={showGameToggle ? bandToggle('Game log', 'games') : undefined} />
            {gameLogEmpty || loadingFromEmpty ? (
                <span className={styles.empty} role={loadingFromEmpty ? 'status' : undefined}>
                    {loadingFromEmpty ? 'Loading recent games…' : seasonError ? 'Recent games unavailable.' : 'No games yet'}
                </span>
            ) : (
                <GameLogTable
                    key={selectedSeason}
                    ref={gameGrid}
                    loadingHeight={loadingGrid?.gridHeight}
                    games={gameLog}
                    compact={compact}
                    loading={loadingGames}
                    fantasyPointsMap={showFantasy ? fantasyPointsMap : null}
                    hasMore={hasMoreGames}
                    loadingMore={gameLogLoading && gameLog.length > 0}
                    loadOnScroll={false}
                    onLoadMore={loadMoreGames}
                    error={gameLogError}
                    onRetry={() => { void retryGames(true) }}
                    showHeading={false}
                    embedded
                    previewCount={opened.games === true ? undefined : previewCount}
                    onShowAll={() => toggleSection('games')}
                />
            )}
        </Card>
    )
    const newsCard = (
        <Card padding="none" elevated="none" style={CARD}>
            {bandToggle('News', 'news')}
            {opened.news === true ? (
                <div className={styles.cardBody}>
                    {newsLoading ? <span className={styles.meta}>Loading news…</span> : newsError ? <Button size="sm" variant="outline" title="Retry news" onClick={() => { void retryNews(true) }} /> : news.length === 0 ? <span className={styles.meta}>No recent news.</span> : news.map(item => {
                        const body = <>
                            <span className={styles.rowTitle}>{item.title}</span>
                            <span className={styles.summary}>{item.summary}</span>
                            <span className={styles.meta}>{[item.source, formatLeagueDate(item.published_at, timezone)].filter(Boolean).join(' · ')}</span>
                        </>
                        return item.url && /^https?:\/\//.test(item.url)
                            ? <a key={item.id} href={item.url} target="_blank" rel="noopener" className={styles.newsLink}>{body}</a>
                            : <div key={item.id} className={styles.newsItem}>{body}</div>
                    })}
                </div>
            ) : null}
        </Card>
    )
    const historyCard = showTransactions ? (
        <Card padding="none" elevated="none" style={CARD}>
            {bandToggle('League history', 'history')}
            {opened.history === true ? (
                <div className={styles.cardBody}>
                    {historyLoading ? <span className={styles.meta}>Loading history…</span> : transactionsError ? <Button size="sm" variant="outline" title="Retry history" onClick={() => { void retryHistory(true) }} /> : <TransactionHistory key={ownerIdentity} playerId={id} leagueId={leagueId!} transactions={transactions} showHeading={false} />}
                </div>
            ) : null}
        </Card>
    ) : null

    return (
        <>
            <Page title={player.display_name}>
                <div key={ownerIdentity} className={styles.initialSlot}>
                <PlayerHeader locks={locks}
                    player={player}
                    rosterStatus={rosterStatus}
                    ownTeamName={current?.team_name}
                    leagueActive={!!current || !membershipValidated}
                    action={action}
                    onDrop={handleDrop}
                    actionsReady={actionsReady}
                    dropDisabled={dropping}
                    saved={savedPlayers.confirmedIds.has(id)}
                    saveDisabled={!bookmarkReady || savedPlayers.pendingIds.has(id)}
                    onRetrySaved={membershipValidated && online && !savedPlayers.verified && !savedPlayers.loading ? savedPlayers.refresh : undefined}
                    saveError={savedPlayers.error}
                    onToggleSave={showBookmark ? toggleSavePlayer : undefined}
                    reserveSave={!!leagueId && !!memberId}
                    backControl={<BackButton onClick={goBack} />}
                    compact={usableWidth < 600}
                    padX={padX}
                />
                <ScrollArea data-testid="player-detail-scroll" style={FILL} contentClassName={styles.scroll} contentStyle={{ paddingInline: padX }}>
                    <div className={cx(styles.body, twoColumn && styles.columns)}>
                        <div className={styles.stack}>
                            {infoCard}
                            {averagesCard}
                        </div>
                        <div className={styles.stack}>
                            {gameLogCard}
                            <div className={cx(styles.folds, !compact && showTransactions && styles.wideFolds)}>
                                {newsCard}
                                {historyCard}
                            </div>
                        </div>
                        {dataWarnings.map(message => <span key={message} className={styles.warningText}>{message}</span>)}
                        {seasonError && !seasonLoading && <Button size="sm" variant="outline" title="Retry season" onClick={retrySeason} />}
                        {!loadedPlayer && !loading ? <span className={styles.errorText}>{playerError ?? 'Player not found.'}</span> : null}
                    </div>
                </ScrollArea>
                </div>
            </Page>

            <QuickAddModals quickAdd={quickAdd} memberId={current?.id} limits={limits} allowIR={currentLeague?.status !== 'offseason'} />
        </>
    )
}
