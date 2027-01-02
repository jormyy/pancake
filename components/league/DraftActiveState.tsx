import { useWindowDimensions } from '@/lib/window-dimensions'
import type { Draft } from '@/lib/draft'
import type { LeagueStatus } from '@/types/database'
import panelStyles from '@/components/league/draftPanel.module.css'
import styles from './DraftActiveState.module.css'

const OPEN_DRAFT_STATUSES = new Set(['pending', 'in_progress', 'paused'])

type ActiveDraftProps = {
    activeDraft: Draft | null
    activeDraftLoading: boolean
    leagueStatus?: LeagueStatus
    isCommissioner: boolean
    draftLoading: boolean
    /** The draft itself is being started or changed. Joining it does not wait for that. */
    draftChanging: boolean
    filterType?: 'auction' | 'snake'
    onJoinDraft: () => void
    onReseedRookiePicks: () => void
}

type ActiveDraftErrorProps = {
    activeDraftError?: string | null
    onRetryActiveDraft: () => void
}

function activeDraftButtonLabel(draft: Draft, leagueStatus?: LeagueStatus) {
    const mock = draft.isMock ? 'Mock ' : ''
    const kind = draft.draftType === 'snake' ? 'Rookie Draft' : 'Auction Draft'
    if (draft.status === 'completed' && draft.draftType === 'snake') {
        return leagueStatus === 'drafting' ? 'Resolve Rookie Draft' : 'View Rookie Draft Results'
    }
    // A stopped room has no trim prompt, so an over-limit team trims from Roster and this stays a results link.
    if (draft.status === 'cancelled' && draft.draftType === 'snake') return 'View Rookie Draft Results'
    return `${draft.status === 'paused' ? 'Resume' : 'Join'} ${mock}${kind}`
}

function activeDraftTitle(draft: Draft) {
    if (draft.status === 'completed') return 'Draft Results'
    if (draft.status === 'cancelled') return 'Draft Stopped'
    if (draft.status === 'pending') return 'Upcoming Draft'
    return 'Live Draft'
}

export function ActiveDraftEntry({
    activeDraft,
    activeDraftLoading,
    leagueStatus,
    isCommissioner,
    draftLoading,
    draftChanging,
    filterType,
    onJoinDraft,
    onReseedRookiePicks,
}: ActiveDraftProps) {
    const { height } = useWindowDimensions()
    const compactActiveDraft = height < 500

    if (activeDraftLoading) {
        return null
    }

    if (!activeDraft || (filterType && activeDraft.draftType !== filterType)) {
        return null
    }

    const showSyncPicks = OPEN_DRAFT_STATUSES.has(activeDraft.status) && activeDraft.draftType === 'snake' && !activeDraft.isMock && isCommissioner
    const joinButton = (
        <button
            type="button"
            className={compactActiveDraft ? panelStyles.draftButtonCompact : panelStyles.draftButton}
            onClick={onJoinDraft}
            disabled={draftLoading}
            aria-label={activeDraftButtonLabel(activeDraft, leagueStatus)}
        >
            <span className={styles.oneLineButtonText}>{activeDraftButtonLabel(activeDraft, leagueStatus)}</span>
        </button>
    )
    const syncButton = showSyncPicks ? (
        <button
            type="button"
            className={compactActiveDraft ? panelStyles.secondaryDraftButtonCompact : panelStyles.secondaryDraftButton}
            onClick={onReseedRookiePicks}
            disabled={draftLoading || draftChanging}
            aria-label="Sync traded picks"
        >
            <span className={styles.oneLineSecondaryText}>Sync Traded Picks</span>
        </button>
    ) : null

    if (compactActiveDraft) {
        return (
            <div className={panelStyles.panelCardCompactRow}>
                <div className={styles.activeDraftCompactRow}>
                    <span className={panelStyles.panelTitleCompact}>{activeDraftTitle(activeDraft)}</span>
                    {joinButton}
                    {syncButton}
                </div>
            </div>
        )
    }

    return (
        <div className={panelStyles.panelCard}>
            <span className={panelStyles.panelTitle}>{activeDraftTitle(activeDraft)}</span>
            {joinButton}
            {showSyncPicks ? (
                <div className={styles.syncWrap}>
                    {syncButton}
                    <span className={styles.syncHint}>Adds picks traded since the last sync.</span>
                </div>
            ) : null}
        </div>
    )
}

export function ActiveDraftErrorNotice({ activeDraftError, onRetryActiveDraft }: ActiveDraftErrorProps) {
    if (!activeDraftError) return null
    const message = 'Live draft status could not refresh. Select to retry.'
    return (
        <button type="button" className={styles.errorNotice} onClick={onRetryActiveDraft} aria-label={message} aria-live="polite">
            <span className={styles.errorNoticeText}>{message}</span>
        </button>
    )
}
