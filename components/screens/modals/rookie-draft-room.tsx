import { ListHeader } from '@/components/ui/ListHeader'
import { RookiePickRow, rookiePickRowStyles } from '@/components/league/draft-room/RookiePickRow'
import { PlayerRowContent } from '@/components/player/PlayerRowContent'
import { useWindowDimensions } from '@/lib/window-dimensions'
import { VirtualList } from '@/components/ui/VirtualList'
import { TextField } from '@/components/ui/TextField'
import { cx } from '@/lib/cx'
import styles from './rookie-draft-room.module.css'
import { ScreenFrame } from '@/components/ui/ScreenFrame'
import { useLocalSearchParams, useRouter } from '@/lib/navigation'
import { useLeagueContext } from '@/contexts/league-context'
import { type RookieClassStatus, type RookieDestination, type RookieProspect, type SnakePick } from '@/lib/rookieDraft'
import { type RookieSelection, type RookieSelectionOutcome } from '@/hooks/useRookieDraftRoomController'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { draftYearForSeason, leagueSeasonYear } from '@/lib/picks'
import { breakpoints, colors, spacing } from '@/constants/tokens'
import { MotionPressable } from '@/components/Motion'
import { Sheet } from '@/components/ui/Sheet'
import { Button } from '@/components/ui/Button'
import { showSuccess } from '@/lib/alert'
import { countLabel, formatCountdown } from '@/lib/format'

import { DraftAdminBar } from '@/components/league/draft-room/DraftAdminBar'
import { DraftScreenHeader } from '@/components/league/draft-room/DraftScreenHeader'
import { DraftNotFoundState } from '@/components/league/draft-room/DraftNotFoundState'
import { useDraftAdminControls } from '@/components/league/draft-room/useDraftAdminControls'
import { useRookieDraftRoomController } from '@/hooks/useRookieDraftRoomController'
import { SettingsRow, SettingsToggle } from '@/components/settings/SettingsGroup'

import { ErrorBanner } from '@/components/ui/ErrorBanner'
import { LoadingState } from '@/components/ui/LoadingState'
import { partitionRoster, planRookiePlacement, rosterLimits, type RosterLimits } from '@/lib/roster-capacity'
import type { RosterPlayer } from '@/lib/roster'

export default function RookieDraftRoomScreen() {
    const { draftId } = useLocalSearchParams<{ draftId: string }>()
    const { current, currentLeague, isCommissioner } = useLeagueContext()
    const limits = rosterLimits(currentLeague)
    const router = useRouter()
    const { width, height } = useWindowDimensions()
    const compactLandscape = width >= 600 && height < 500

    const isDesktop = width >= breakpoints.desktop && !compactLandscape
    const myMemberId = current?.id

    const {
        state,
        actionsReady,
        canAct,
        loading,
        loadError,
        prospectsLoadError,
        query,
        setQuery,
        prospects,
        prospectsLoading,
        picking,
        draftToTaxi,
        setDraftToTaxi,
        activeTab,
        setActiveTab,
        secondsLeft,
        pickError,
        completionError,
        rosterOverflow,
        rosterForDrop,
        resolvingOverflow,
        trimOverflow,
        trimmingId,
        trimAwaitingLimits,
        memberId,
        refresh,
        handleTrimDrop,
        handlePick,
        handleCommissionerPick,
        resolveByDrop,
        selection,
        selectionOutcome,
        beginSelection,
        chooseSelectionDestination,
        toggleSelectionDrop,
        cancelSelection,
        confirmSelection,
    } = useRookieDraftRoomController({
        draftId,
        memberId: myMemberId,
        leagueId: currentLeague?.id,
        rosterSize: limits?.rosterSize ?? null,
    })

    const { handleStopDraft, handleResetDraft, handlePauseDraft, handleResumeDraft, adminBusy } =
        useDraftAdminControls({
            canAct,
            draftId,
            refresh,
            onStopped: () => navigateBackToDraftList(),
            onReset: () => showSuccess('Draft Reset', 'The rookie draft has been reset to the first pick.'),
            confirmCopy: {
                stop: 'This ends the rookie draft now. Players already drafted stay on their rosters, and picks not yet made are used up. The season starts after every roster fits or at the opening-night deadline. This cannot be undone.',
                reset: 'This clears every pick, returns all pick assets and every player dropped to make a pick (unless another team has since added that player), and restarts the draft from the first selection. This cannot be undone.',
                pause: 'This freezes the pick clock until the commissioner resumes the draft.',
                resume: 'This restarts the draft clock and allows picks again.',
            },
        })

    function navigateBackToDraftList() {
        router.dismissTo('/league?tab=draft')
    }

    if (!state) {
        return (
            <>
                <ScreenFrame className={styles.container}>
                    <DraftScreenHeader title="Rookie Draft" onBack={() => navigateBackToDraftList()} />
                    {loading || loadError ? <div className={styles.center}>
                        {loading ? <LoadingState /> : (
                            <ErrorBanner message="Could not load this draft. Tap to retry." onRetry={() => { void refresh() }} />
                        )}
                    </div> : <DraftNotFoundState onBack={navigateBackToDraftList} />}
                </ScreenFrame>
            </>
        )
    }

    if (state.draft.leagueId !== currentLeague?.id) {
        return <ScreenFrame className={styles.container}>
            <DraftScreenHeader title="Rookie Draft" onBack={() => navigateBackToDraftList()} />
            <div className={styles.center}>
                <span className={styles.emptyText}>This draft belongs to another league. Select its league to continue.</span>
            </div>
        </ScreenFrame>
    }

    const { draft, picks, nextPick } = state
    const isMyTurn = nextPick?.memberId === memberId
    const stopped = draft.status === 'cancelled'
    const isPaused = draft.status === 'paused'
    const isDone = draft.status === 'completed' || stopped
    const canCommissionerPick =
        isCommissioner && isPaused && draft.pauseReason === 'timer_expired_commissioner_pick' && !!nextPick
    const canUsePauseControl = !canCommissionerPick
    const pickTimerExpired =
        draft.status === 'in_progress' && !!nextPick?.timerExpiresAt && secondsLeft === 0
    const draftTitle = `${draft.seasonYear == null ? '' : `${draftYearForSeason(leagueSeasonYear(draft.seasonYear))} `}${draft.isMock ? 'Mock Rookie Draft' : 'Rookie Draft'}`

    const isPending = draft.status === 'pending'
    const totalPicks = picks.length
    const madePicks = picks.filter((p) => p.player || p.skippedAt).length
    const currentRound = nextPick?.round
        ?? (state.orders.length > 0 ? Math.ceil(totalPicks / state.orders.length) : 1)
    const upNext = nextPick ? picks.find(pick => pick.overallPick > nextPick.overallPick && !pick.player && !pick.skippedAt) ?? null : null
    const classYear = draft.seasonYear == null ? null : draftYearForSeason(leagueSeasonYear(draft.seasonYear))
    const classNotice = rookieClassNotice(state.classStatus ?? null, classYear)
    const choosesPlacement = !draft.isMock && isMyTurn && !canCommissionerPick

    return (
        <>

            <Sheet visible={!!rosterOverflow} title="Roster Full"
                onClose={() => { if (!resolvingOverflow) navigateBackToDraftList() }}>
                <div className={styles.overflowCard}>
                    <span className={styles.overflowBody}>
                        You drafted{' '}
                        <span className={styles.bold}>{rosterOverflow?.newPlayerName}</span>
                        {' '}but your active roster is over capacity. Drop a player before setting lineups or adding players.
                    </span>
                    <Button variant="secondary" title="Back to League" accessibilityLabel="Back to League"
                        disabled={resolvingOverflow} onPress={() => navigateBackToDraftList()} />
                    {rosterForDrop.length > 0 && (
                        <>
                            <span className={styles.overflowDropLabel}>Drop a player:</span>
                            <div className={styles.list}>
                                {rosterForDrop.map((rp) => (
                                    <DropChoice key={rp.id} player={rp} disabled={resolvingOverflow || !actionsReady} onPress={() => resolveByDrop(rp.id)} />
                                ))}
                            </div>
                        </>
                    )}
                </div>
            </Sheet>

            <Sheet visible={!!trimOverflow || trimAwaitingLimits} title="Trim Your Roster"
                onClose={() => { if (!trimmingId) navigateBackToDraftList() }}>
                <div className={styles.overflowCard}>
                    {trimOverflow ? (
                        <span className={styles.overflowBody}>
                            Your active roster is{' '}
                            <span className={styles.bold}>{trimOverflow.excess} over</span>
                            {' '}the limit. Drop {countLabel(trimOverflow.excess, 'player')} before setting lineups or adding players.
                        </span>
                    ) : (
                        <span className={styles.overflowBody} aria-live="polite">
                            Roster settings are loading. Drop choices return once the league limit is known.
                        </span>
                    )}
                    <Button variant="secondary" title="Back to League" accessibilityLabel="Back to League"
                        disabled={!!trimmingId} onPress={() => navigateBackToDraftList()} />
                    {trimOverflow ? <span className={styles.overflowDropLabel}>Select a player to drop:</span> : null}
                    <div className={styles.list}>
                        {trimOverflow?.dropList.map((rp) => (
                            <DropChoice key={rp.id} player={rp} disabled={!!trimmingId || !actionsReady} onPress={() => handleTrimDrop(rp.id)} />
                        ))}
                    </div>
                </div>
            </Sheet>

            <RookieSelectionSheet
                selection={selection}
                limits={limits}
                nextPick={nextPick}
                memberId={memberId}
                picking={picking}
                actionsReady={actionsReady}
                onDestination={chooseSelectionDestination}
                onToggleDrop={toggleSelectionDrop}
                onCancel={cancelSelection}
                onConfirm={() => { void confirmSelection() }}
            />

            <ScreenFrame className={styles.container}>
                <DraftScreenHeader title={draftTitle} onBack={() => navigateBackToDraftList()}>
                    {isCommissioner && !isDone && isDesktop ? (
                        <DraftAdminBar
                            disabled={adminBusy || !actionsReady}
                            inline
                            showLabel={false}
                            isPaused={isPaused}
                            showPause={canUsePauseControl}
                            onPause={handlePauseDraft}
                            onResume={handleResumeDraft}
                            onReset={handleResetDraft}
                            onStop={handleStopDraft}
                        />
                    ) : null}
                </DraftScreenHeader>
                {loadError ? <ErrorBanner message="Draft updates are unavailable. Tap to retry." onRetry={() => { void refresh() }} /> : null}
                {!draft.isMock && !isDone && canCommissionerPick ? (
                    <SettingsRow
                        label="Draft to taxi"
                        detail="Players cannot return to your taxi after leaving it."
                        role="switch"
                        checked={draftToTaxi}
                        disabled={picking || !actionsReady}
                        accessibilityLabel="Draft this pick directly into taxi"
                        onPress={() => setDraftToTaxi(!draftToTaxi)}
                        accessory={<SettingsToggle on={draftToTaxi} />}
                    />
                ) : null}
                <div className={cx(styles.body, isDesktop && styles.bodyDesktop)}>
                    <div className={cx(styles.topDraftPanel, compactLandscape && styles.topDraftPanelCompact)}>
                        <div className={cx(styles.banner, compactLandscape && styles.bannerCompact, isDone && styles.bannerDone, isPaused && styles.bannerPaused)}>
                            {isDone ? (
                                <span className={cx(styles.bannerTitle, compactLandscape && styles.oneLine)}>
                                    {stopped ? (draft.isMock ? 'Mock Draft Stopped' : 'Draft Stopped') : draft.isMock ? 'Mock Draft Complete' : 'Draft Complete'}
                                </span>
                            ) : isPending ? (
                                <>
                                    <span className={cx(styles.bannerTitle, compactLandscape && styles.oneLine)}>
                                        Waiting to Start
                                    </span>
                                    <span className={cx(styles.bannerSub, compactLandscape && styles.oneLine)}>
                                        {draft.isMock
                                            ? 'Picks unlock when the room creator starts the draft.'
                                            : 'Picks unlock when the commissioner starts the draft.'}
                                    </span>
                                </>
                            ) : isPaused ? (
                                <>
                                    <span className={cx(styles.bannerTitle, compactLandscape && styles.oneLine)}>
                                        {canCommissionerPick ? 'Commissioner Pick Needed' : 'Draft Paused'}
                                    </span>
                                    <span className={cx(styles.bannerSub, compactLandscape && styles.oneLine)}>
                                        {canCommissionerPick
                                            ? `Pick for ${nextPick?.teamName ?? 'the team on the clock'} to resume the draft.`
                                            : 'Commissioner will resume the pick clock.'}
                                    </span>
                                </>
                            ) : (
                                <>
                                    <div className={styles.bannerRow}>
                                        <span className={cx(styles.bannerTitle, styles.oneLine)}>
                                            Round {currentRound} · Pick {madePicks + 1} of {totalPicks}
                                        </span>
                                        {secondsLeft != null && (
                                            <span className={cx(styles.bannerClock, secondsLeft <= 10 && styles.bannerClockUrgent)}>
                                                {formatCountdown(secondsLeft)}
                                            </span>
                                        )}
                                    </div>
                                    {nextPick && (
                                        <span className={cx(styles.bannerSub, styles.oneLine)}>
                                            On the clock:{' '}
                                            <span className={cx(isMyTurn && styles.bannerMe)}>
                                                {nextPick.teamName}
                                                {isMyTurn ? ' (you)' : ''}
                                            </span>
                                        </span>
                                    )}
                                    {upNext ? (
                                        <span className={cx(styles.bannerSub, styles.oneLine)}>
                                            Up next:{' '}
                                            <span className={cx(upNext.memberId === memberId && styles.bannerMe)}>
                                                {upNext.teamName}
                                                {upNext.memberId === memberId ? ' (you)' : ''}
                                            </span>
                                        </span>
                                    ) : null}
                                </>
                            )}
                        </div>

                        {isCommissioner && !isDone && !isDesktop ? (
                            <DraftAdminBar
                                disabled={adminBusy || !actionsReady}
                                isPaused={isPaused}
                                showPause={canUsePauseControl}
                                showLabel={!compactLandscape}
                                onPause={handlePauseDraft}
                                onResume={handleResumeDraft}
                                onReset={handleResetDraft}
                                onStop={handleStopDraft}
                                className={compactLandscape ? styles.adminBarCompact : styles.adminBarWide}
                            />
                        ) : null}
                    </div>

                    {selectionOutcome ? <SelectionOutcomeBanner outcome={selectionOutcome} /> : null}
                    {completionError ? <ErrorBanner
                        message={`Could not finish the roster check. ${completionError} Tap to retry.`}
                        onRetry={() => { void refresh() }} /> : null}
                    <div className={styles.tabs}>
                        <MotionPressable
                            className={cx(styles.tab, activeTab === 'prospects' && styles.tabActive)}
                            onPress={() => setActiveTab('prospects')}
                            accessibilityLabel="Show prospects"
                        >
                            <span className={cx(styles.tabText, activeTab === 'prospects' && styles.tabTextActive)}>
                                Prospects
                            </span>
                        </MotionPressable>
                        <MotionPressable
                            className={cx(styles.tab, activeTab === 'board' && styles.tabActive)}
                            onPress={() => setActiveTab('board')}
                            accessibilityLabel="Show pick board"
                        >
                            <span className={cx(styles.tabText, activeTab === 'board' && styles.tabTextActive)}>
                                Pick Board
                            </span>
                        </MotionPressable>
                    </div>

                    {activeTab === 'prospects' ? (
                        <>
                            <div className={cx(styles.searchContainer, compactLandscape && styles.searchContainerCompact)}>
                                <TextField
                                    className={styles.searchInput}
                                    placeholder="Search prospects…"
                                    placeholderTextColor={colors.inputPlaceholder}
                                    value={query}
                                    onChangeText={setQuery}
                                    autoCorrect={false}
                                    accessibilityLabel="Search prospects"
                                />
                            </div>

                            {pickError && (
                                <div className={styles.pickErrorBanner}>
                                    <span className={styles.pickErrorText}>{pickError}</span>
                                </div>
                            )}

                            {prospectsLoadError ? <ErrorBanner message="Could not load prospects. Tap to retry." onRetry={() => { void refresh() }} /> : null}
                            {classNotice && !prospectsLoadError ? (
                                <div className={cx(styles.classNotice, classNotice.tone === 'warning' && styles.classNoticeWarning)}>
                                    <span className={styles.classNoticeTitle}>{classNotice.title}</span>
                                    <span className={styles.classNoticeBody}>{classNotice.body}</span>
                                </div>
                            ) : null}
                            <VirtualList
                                className={styles.list}
                                data={prospects}
                                keyExtractor={(p) => p.id}
                                ItemSeparatorComponent={ItemSeparator}
                                ListEmptyComponent={
                                    !prospectsLoading && !prospectsLoadError ? (
                                        <div className={styles.emptyProspects}>
                                            <span className={styles.emptyText}>
                                                {query.trim() ? 'No matching prospects' : classNotice?.empty ?? 'No prospects available'}
                                            </span>
                                        </div>
                                    ) : null
                                }
                                renderItem={({ item }) => (
                                    <ProspectRow
                                        player={item}
                                        canPick={!isDone && !isPending && !pickTimerExpired && (!isPaused || canCommissionerPick)
                                            && (isMyTurn || canCommissionerPick)}
                                        picking={picking || !actionsReady}
                                        onPick={canCommissionerPick ? handleCommissionerPick : choosesPlacement ? beginSelection : handlePick}
                                        actionLabel={canCommissionerPick ? 'Commish Pick' : choosesPlacement ? 'Select' : 'Pick'}
                                    />
                                )}
                            />
                        </>
                    ) : (
                        <VirtualList
                            className={styles.list}
                            data={picks}
                            keyExtractor={(p) => String(p.overallPick)}
                            ItemSeparatorComponent={ItemSeparator}
                            ListHeaderComponent={PickBoardHeader}
                            renderItem={({ item }) => (
                                <RookiePickRow item={item} myMemberId={memberId} nextPick={isDone ? null : nextPick} />
                            )}
                        />
                    )}
                </div>
            </ScreenFrame>
        </>
    )
}


function DropChoice({ player, disabled, onPress }: { player: RosterPlayer; disabled: boolean; onPress: () => void }) {
    const info = player.players
    return (
        <MotionPressable
            accessibilityLabel={`Drop ${info?.display_name ?? 'Player'}`}
            className={styles.overflowDropRow}
            onPress={onPress}
            disabled={disabled}
        >
            <PlayerRowContent name={info?.display_name ?? 'Player'} nbaId={info?.nba_id} team={info?.nba_team}
                positions={info?.position ? [info.position] : []}
                birthdate={info?.birthdate} yearsExp={info?.years_exp} careerGames={info?.career_regular_season_games} injuryStatus={info?.injury_status} />
        </MotionPressable>
    )
}

function ProspectRow({
    player,
    canPick,
    picking,
    onPick,
    actionLabel = 'Pick',
}: {
    player: RookieProspect
    canPick: boolean
    picking: boolean
    onPick: (player: RookieProspect) => void
    actionLabel?: string
}) {
    return (
        <MotionPressable
            className={styles.resultRow}
            onPress={!canPick || picking ? undefined : () => onPick(player)}
            disabled={!canPick || picking}
            accessibilityRole={canPick ? 'button' : 'text'}
            accessibilityLabel={canPick ? `${actionLabel} ${player.display_name}` : player.display_name}
        >
            <PlayerRowContent name={player.display_name} nbaId={player.nba_id} team={player.nba_team}
                positions={player.position ? [player.position] : []} playerId={player.id} yearsExp={player.years_exp} careerGames={player.career_regular_season_games} injuryStatus={player.injury_status}
                stats={prospectDraftLabel(player)} />
            {canPick && (
                <span className={styles.pickBtn}>{actionLabel}</span>
            )}
        </MotionPressable>
    )
}

function prospectDraftLabel(player: RookieProspect): string | undefined {
    const overall = player.draft_overall_pick ?? player.nba_draft_number
    if (overall == null) return undefined
    return player.draft_round != null ? `NBA draft #${overall} · Rd ${player.draft_round}` : `NBA draft #${overall}`
}

type ClassNotice = { title: string; body: string; empty: string; tone: 'info' | 'warning' }

function rookieClassNotice(status: RookieClassStatus | null, classYear: number | null): ClassNotice | null {
    if (!status) return null
    const year = classYear ?? status.draftYear
    if (status.state === 'failed') {
        return {
            tone: 'warning',
            title: `The ${year} NBA draft class could not be loaded`,
            body: status.eligibleCount > 0
                ? `The official board did not load, so it cannot be checked. Players with a confirmed ${year} draft selection are still listed.`
                : 'The official board did not load. Prospects appear once the next import succeeds.',
            empty: 'The draft class is not available yet',
        }
    }
    if (status.state === 'not_imported') {
        return status.eligibleCount > 0 ? null : {
            tone: 'info',
            title: `The ${year} NBA draft class is not imported yet`,
            body: `Only players selected in the ${year} NBA draft can be picked. They appear here once the class loads.`,
            empty: 'The draft class is not available yet',
        }
    }
    if (status.state === 'incomplete') {
        return {
            tone: 'warning',
            title: `${status.eligibleCount} of ${status.officialCount} draftees confirmed`,
            body: `Some ${year} NBA draft selections are still being matched to players. Unmatched players cannot be picked yet.`,
            empty: 'Every confirmed draftee has been taken',
        }
    }
    if (status.availableCount === 0 && status.eligibleCount > 0) {
        return {
            tone: 'info',
            title: `Every ${year} draftee has been taken`,
            body: 'No eligible players remain in this class.',
            empty: 'Every draftee has been taken',
        }
    }
    return null
}

const DESTINATION_COPY: Record<RookieDestination, string> = {
    active: 'Joins your active roster.',
    taxi: 'Starts on your taxi squad. Players cannot return to taxi after leaving it.',
    drop: 'Released to waivers right away. The pick is still used.',
}

function RookieSelectionSheet({
    selection,
    limits,
    nextPick,
    memberId,
    picking,
    actionsReady,
    onDestination,
    onToggleDrop,
    onCancel,
    onConfirm,
}: {
    selection: RookieSelection | null
    limits: RosterLimits | null
    nextPick: SnakePick | null
    memberId?: string
    picking: boolean
    actionsReady: boolean
    onDestination: (destination: RookieDestination) => void
    onToggleDrop: (rosterPlayerId: string) => void
    onCancel: () => void
    onConfirm: () => void
}) {
    const player = selection?.player
    const roster = selection?.roster ?? null
    const plan = selection && roster && limits ? planRookiePlacement(roster, limits, selection.destination, selection.dropIds) : null
    const stale = !!selection && (nextPick?.overallPick !== selection.expectedOverallPick || nextPick?.memberId !== memberId)
    const taxiOpen = !!player?.taxi_eligible && (limits?.taxiSlots ?? 0) > 0
    const options: { label: string; value: RookieDestination }[] = [
        { label: 'Active', value: 'active' },
        ...(taxiOpen ? [{ label: 'Taxi', value: 'taxi' as const }] : []),
        { label: 'Drop rookie', value: 'drop' },
    ]
    const dropList: RosterPlayer[] = plan?.dropChoices && roster ? partitionRoster(roster)[plan.dropChoices] : []
    const droppedNames = roster?.filter(row => selection?.dropIds.includes(row.id)).map(row => row.players?.display_name ?? 'Player') ?? []
    const canConfirm = !!plan?.valid && !stale && actionsReady && !picking
    return (
        <Sheet visible={!!selection} title={player ? `Draft ${player.display_name}` : 'Draft'} onClose={() => { if (!picking) onCancel() }}>
            {selection && player ? (
                <div className={styles.overflowCard}>
                    <span className={styles.overflowBody}>
                        Pick {selection.expectedOverallPick}{prospectDraftLabel(player) ? ` · ${prospectDraftLabel(player)}` : ''}
                    </span>
                    <SegmentedControl
                        options={options}
                        value={selection.destination}
                        onChange={onDestination}
                        accessibilityLabel="Where the rookie goes"
                        equalWidth
                    />
                    <span className={styles.overflowBody}>{DESTINATION_COPY[selection.destination]}</span>
                    {selection.rosterError ? <span className={styles.pickErrorText}>Could not load your roster. {selection.rosterError} Cancel and try again.</span> : null}
                    {!roster && !selection.rosterError ? <LoadingState /> : null}
                    {!limits && roster ? <span className={styles.overflowBody}>Roster settings are loading.</span> : null}
                    {plan?.dropChoices ? (
                        <>
                            <span className={styles.overflowDropLabel}>
                                {plan.dropChoices === 'active' ? 'Your active roster is full. Choose who to drop:' : 'Your taxi squad is full. Choose who to drop:'}
                            </span>
                            <div className={styles.list}>
                                {dropList.map(row => {
                                    const chosen = selection.dropIds.includes(row.id)
                                    return (
                                        <MotionPressable
                                            key={row.id}
                                            role="checkbox"
                                            aria-checked={chosen}
                                            accessibilityState={{ checked: chosen, disabled: picking }}
                                            accessibilityLabel={`Drop ${row.players?.display_name ?? 'Player'}`}
                                            className={cx(styles.overflowDropRow, chosen && styles.dropRowChosen)}
                                            onPress={() => onToggleDrop(row.id)}
                                            disabled={picking}
                                        >
                                            <PlayerRowContent name={row.players?.display_name ?? 'Player'} nbaId={row.players?.nba_id} team={row.players?.nba_team}
                                                positions={row.players?.position ? [row.players.position] : []}
                                                birthdate={row.players?.birthdate} yearsExp={row.players?.years_exp} careerGames={row.players?.career_regular_season_games} injuryStatus={row.players?.injury_status} />
                                            <span className={cx(styles.dropMark, chosen && styles.dropMarkChosen)}>{chosen ? 'Dropping' : 'Drop'}</span>
                                        </MotionPressable>
                                    )
                                })}
                            </div>
                        </>
                    ) : null}
                    {plan && limits ? (
                        <div className={styles.preview} aria-live="polite">
                            <span className={styles.previewTitle}>After this pick</span>
                            <span className={cx(styles.previewLine, plan.activeOver > 0 && styles.previewOver)}>
                                Active roster {plan.activeAfter} of {limits.rosterSize}{plan.activeOver > 0 ? ` · ${plan.activeOver} over` : ''}
                            </span>
                            <span className={cx(styles.previewLine, plan.taxiOver > 0 && styles.previewOver)}>
                                Taxi {plan.taxiAfter} of {limits.taxiSlots}{plan.taxiOver > 0 ? ` · ${plan.taxiOver} over` : ''}
                            </span>
                            {droppedNames.length > 0 ? <span className={styles.previewLine}>Dropping {droppedNames.join(', ')}</span> : null}
                            {selection.destination === 'drop' ? <span className={styles.previewLine}>{player.display_name} goes to waivers</span> : null}
                        </div>
                    ) : null}
                    {stale ? <span className={styles.pickErrorText}>This pick is no longer yours to make. Cancel and check the board.</span> : null}
                    {selection.error ? <span className={styles.pickErrorText} aria-live="assertive">{selection.error}</span> : null}
                    <div className={styles.sheetActions}>
                        <Button variant="secondary" title="Cancel" accessibilityLabel="Cancel this pick" disabled={picking} onPress={onCancel} style={SHEET_ACTION} />
                        <Button title={picking ? 'Drafting…' : 'Confirm pick'} accessibilityLabel={`Confirm drafting ${player.display_name}`}
                            disabled={!canConfirm} onPress={onConfirm} style={SHEET_ACTION} />
                    </div>
                </div>
            ) : null}
        </Sheet>
    )
}

function SelectionOutcomeBanner({ outcome }: { outcome: RookieSelectionOutcome }) {
    const where = outcome.destination === 'taxi' ? 'Added to your taxi squad.'
        : outcome.destination === 'drop' ? 'Released to waivers. The pick is used.' : 'Added to your active roster.'
    return (
        <div className={styles.outcome} aria-live="polite">
            <span className={styles.outcomeTitle}>You drafted {outcome.playerName} with pick {outcome.overallPick}</span>
            <span className={styles.outcomeBody}>
                {where}{outcome.droppedNames.length > 0 ? ` Dropped ${outcome.droppedNames.join(', ')}.` : ''}
            </span>
        </div>
    )
}

const ItemSeparator = () => <div className={styles.separator} />

/** React Native styles for the converted ListHeader and Button, which still take them. */
const PICK_HEADER = { paddingHorizontal: spacing.xl, gap: spacing.md }
const SHEET_ACTION = { flex: 1 }

const PickBoardHeader = (
    <ListHeader style={PICK_HEADER}>
        <span className={rookiePickRowStyles.headerNum}>#</span>
        <span className={rookiePickRowStyles.headerTeam}>Team</span>
        <span className={rookiePickRowStyles.headerPlayer}>Player</span>
    </ListHeader>
)
