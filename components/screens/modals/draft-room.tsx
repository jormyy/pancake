import { PlayerRowContent } from '@/components/player/PlayerRowContent'
import { useEffect } from 'react'
import { useWindowDimensions } from '@/lib/window-dimensions'
import { ScreenFrame } from '@/components/ui/ScreenFrame'
import { useLocalSearchParams, useRouter } from '@/lib/navigation'
import { useLeagueContext } from '@/contexts/league-context'
import { breakpoints } from '@/constants/tokens'
import { ScrollArea } from '@/components/ui/ScrollArea'
import { cx } from '@/lib/cx'
import styles from './draft-room.module.css'
import { LoadingState, usePageMetrics } from '@/components/ui'
import { PressButton } from '@/components/Motion'
import { DraftAdminBar } from '@/components/league/draft-room/DraftAdminBar'
import { DraftScreenHeader } from '@/components/league/draft-room/DraftScreenHeader'
import { DraftNotFoundState } from '@/components/league/draft-room/DraftNotFoundState'
import { AuctionDraftSidePanel } from '@/components/league/draft-room/AuctionDraftSidePanel'
import { AuctionIdlePanel } from '@/components/league/draft-room/AuctionIdlePanel'
import { AuctionLivePanel } from '@/components/league/draft-room/AuctionLivePanel'
import { useDraftAdminControls } from '@/components/league/draft-room/useDraftAdminControls'
import { useAuctionDraftRoomController } from '@/hooks/useAuctionDraftRoomController'

const HISTORY_ROW_HEIGHT = 54

export default function DraftRoomScreen({ resolvedDraftId }: { resolvedDraftId?: string } = {}) {
    const { draftId: routeDraftId } = useLocalSearchParams<{ draftId: string }>()
    const draftId = resolvedDraftId ?? routeDraftId
    const { current, isCommissioner } = useLeagueContext()
    const router = useRouter()
    const { width, height } = useWindowDimensions()
    const compactLandscape = width >= 600 && height < 500
    const isDesktop = width >= breakpoints.desktop && !compactLandscape
    const { padX } = usePageMetrics()

    const myMemberId = current?.id

    const controller = useAuctionDraftRoomController({ draftId, memberId: myMemberId })
    const { state, loading, loadError, refresh, budgetByMember } = controller

    const { handleStopDraft, handleResetDraft, handlePauseDraft, handleResumeDraft, adminBusy } =
        useDraftAdminControls({
            canAct: controller.canAct,
            isCurrentVisit: controller.isCurrentVisit,
            draftId,
            refresh,
            onStopped: () => navigateBackToDraftList(),
            confirmCopy: {
                stop: state?.draft.isMock
                    ? 'This ends the mock draft. Its results remain saved. This cannot be undone.'
                    : 'This ends the draft now. Players already drafted stay on their rosters and the league moves into the season. This cannot be undone.',
                reset: 'This wipes every pick, bid, and budget and restarts the draft from scratch. This cannot be undone.',
                pause: 'This freezes nominations and bidding until the commissioner resumes the draft.',
                resume: 'This reopens the draft clock and lets managers nominate and bid again.',
            },
        })

    function navigateBackToDraftList() {
        router.dismissTo('/league?tab=draft')
    }

    useEffect(() => {
        if (!draftId) router.dismissTo('/draft')
    }, [draftId, router])

    if (!draftId) return null

    if (!state) {
        const hasLoadError = loadError != null
        return (
            <>
                <ScreenFrame className={styles.container}>
                    <DraftScreenHeader title="Auction Draft" onBack={() => navigateBackToDraftList()} />
                    {loading && !hasLoadError ? <LoadingState /> : hasLoadError ? <div className={styles.draftEndedContainer}>
                        <span className={styles.draftEndedTitle}>Could not load draft</span>
                        <span className={styles.draftEndedSub}>{loadError}</span>
                        <PressButton
                            className={styles.nominateButton}
                            onClick={refresh}
                        >
                            <span className={styles.nominateButtonText}>Try Again</span>
                        </PressButton>
                    </div> : <DraftNotFoundState onBack={navigateBackToDraftList} />}
                </ScreenFrame>
            </>
        )
    }

    const { draft } = state
    const isPaused = draft.status === 'paused'
    const myBudget = myMemberId ? budgetByMember.get(myMemberId) : undefined
    const draftTitle = draft.isMock ? 'Mock Auction Draft' : 'Auction Draft'
    const myPicks = controller.closedNominations.filter((nomination) =>
        nomination.status === 'sold' && nomination.winningMemberId === myMemberId)
    const historyListHeight = Math.min(
        controller.closedNominations.length * HISTORY_ROW_HEIGHT,
        Math.max(360, height - 300),
    )

    if (draft.status === 'completed' || draft.status === 'cancelled') {
        const stopped = draft.status === 'cancelled'
        return (
            <>
                <ScreenFrame className={styles.container}>
                    <DraftScreenHeader title={draftTitle} onBack={() => navigateBackToDraftList()} />
                    <div className={styles.draftEndedContainer}>
                        <span className={styles.draftEndedTitle}>{stopped ? 'Draft Stopped' : 'Draft Complete'}</span>
                        <span className={styles.draftEndedSub}>
                            {stopped
                                ? draft.isMock
                                    ? 'The commissioner ended the mock draft. Its results remain saved.'
                                    : 'The commissioner ended the draft. Players already drafted are on their rosters; everyone else is a free agent.'
                                : 'Draft results are saved.'}
                        </span>
                        <PressButton
                            className={styles.nominateButton}
                            onClick={() => navigateBackToDraftList()}
                        >
                            <span className={styles.nominateButtonText}>Back to League</span>
                        </PressButton>
                    </div>
                </ScreenFrame>
            </>
        )
    }

    return (
        <>
            <ScreenFrame className={styles.container}>
            <DraftScreenHeader title={draftTitle} onBack={() => navigateBackToDraftList()}>
                {isCommissioner && isDesktop ? (
                    <DraftAdminBar
                        disabled={adminBusy || !controller.actionsReady}
                        inline
                        showLabel={false}
                        isPaused={isPaused}
                        onPause={handlePauseDraft}
                        onResume={handleResumeDraft}
                        onReset={handleResetDraft}
                        onStop={handleStopDraft}
                    />
                ) : null}
                {myBudget?.remaining != null ? (

                    <div className={styles.budgetStat} aria-label={`$${myBudget.remaining} budget left`}>
                        <span className={styles.budgetValue}>${myBudget.remaining}</span>
                        <span className={styles.budgetLabel}>left</span>
                    </div>
                ) : null}
            </DraftScreenHeader>

            {isCommissioner && !isDesktop ? (
                <DraftAdminBar
                    disabled={adminBusy || !controller.actionsReady}
                    isPaused={isPaused}
                    onPause={handlePauseDraft}
                    onResume={handleResumeDraft}
                    onReset={handleResetDraft}
                    onStop={handleStopDraft}
                />
            ) : null}

            {loadError ? (
                <button type="button" className={styles.refreshWarning} onClick={refresh}>
                    <span className={styles.refreshWarningText}>Live draft refresh failed. Tap to retry.</span>
                </button>
            ) : null}

            <div className={styles.keyboard}>
            <ScrollArea
                className={styles.scroll}
                contentClassName={cx(styles.scrollContent, compactLandscape && styles.scrollContentCompact, isDesktop && styles.scrollContentDesktop)}
                contentStyle={{ paddingInline: padX }}
            >
                <div className={cx(styles.columns, compactLandscape && styles.columnsCompact, isDesktop && styles.columnsDesktop)}>
                    <div className={cx(styles.column, compactLandscape && styles.columnCompact, isDesktop && styles.columnMainDesktop)}>
                        {state.openNomination
                            ? <AuctionLivePanel controller={controller} memberId={myMemberId} compact={compactLandscape} />
                            : <AuctionIdlePanel controller={controller} memberId={myMemberId} compact={compactLandscape} />}
                        {isDesktop && myPicks.length > 0 ? (
                            <div className={styles.myPicks}>
                                <span className={styles.sectionLabel} role="heading" aria-level={2}>Your picks ({myPicks.length})</span>
                                <div className={styles.myPicksCard}>
                                    {myPicks.map((pick, index) => (
                                        <div key={pick.id} className={cx(styles.myPickRow, index > 0 && styles.myPickDivider)}>
                                            <PlayerRowContent name={pick.player?.displayName ?? 'Unknown'} nbaId={pick.player?.nbaId} team={pick.player?.nbaTeam}
                                                positions={pick.player?.position ? [pick.player.position] : []} age={pick.player?.age} yearsExp={pick.player?.yearsExp} careerGames={pick.player?.careerGames} injuryStatus={pick.player?.injuryStatus} />
                                            <span className={styles.myPickPrice}>${pick.finalPrice}</span>
                                        </div>
                                    ))}
                                </div>
                            </div>
                        ) : null}
                    </div>

                    <AuctionDraftSidePanel
                        tab={controller.tab}
                        onTabChange={controller.setTab}
                        budgets={state.budgets}
                        closedNominations={controller.closedNominations}
                        budgetByMember={budgetByMember}
                        wonCountByMember={controller.wonCountByMember}
                        myMemberId={myMemberId}
                        compact={compactLandscape}
                        desktop={isDesktop}
                        stacked={isDesktop}
                        historyListHeight={historyListHeight}
                    />
                </div>
            </ScrollArea>
            </div>
            </ScreenFrame>
        </>
    )
}
