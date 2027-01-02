import { useState, type ReactNode } from 'react'
import { useUnsentFormUpdate } from '@/hooks/use-unsent-form-update'
import { ScreenStatusScrollView as ScrollView } from '@/components/ui/ScreenStatusOverlay'
import { Button, usePageMetrics } from '@/components/ui'
import {
    NOMINATION_ORDER_MODE_LABELS,
    ROOKIE_TIMER_EXPIRY_BEHAVIOR_LABELS,
    type Draft,
} from '@/lib/draft'
import type { LeagueStatus } from '@/types/database'
import { DraftTimerControl, type DraftControlProps } from '@/components/league/DraftChips'
import { DraftRuleChips } from '@/components/league/DraftRuleChips'
import { ActiveDraftEntry, ActiveDraftErrorNotice } from '@/components/league/DraftActiveState'
import panelStyles from '@/components/league/draftPanel.module.css'
import { RookiePreparationEntry } from './draft-room/RookiePreparation'
import { PANEL_SCROLL } from '@/components/league/draftPanelScroll'

export function DraftPanel({
    activeDraft,
    activeDraftLoading,
    currentLeagueStatus,
    isCommissioner,
    draftLoading,
    draftChanging,
    activeDraftError,
    onRetryActiveDraft,
    nominationMode,
    onNominationModeChange,
    draftTimerSeconds,
    onDraftTimerSecondsChange,
    rookieRounds,
    onRookieRoundsChange,
    rookieTimerExpiryBehavior,
    onRookieTimerExpiryBehaviorChange,
    onStartDraft,
    onStartRookieDraft,
    onJoinDraft,
    onReseedRookiePicks,
    children,
}: DraftControlProps & {
    activeDraft: Draft | null
    activeDraftLoading: boolean
    currentLeagueStatus?: LeagueStatus
    isCommissioner: boolean
    draftLoading: boolean
    draftChanging: boolean
    activeDraftError?: string | null
    onRetryActiveDraft: () => void
    onStartDraft: () => void
    onStartRookieDraft: () => void
    onJoinDraft: () => void
    onReseedRookiePicks: () => void
    children: ReactNode
}) {
    const { padX } = usePageMetrics()
    const [timerValid, setTimerValid] = useState(true)
    const ready = !activeDraftLoading && !activeDraftError
    const canStartAuction = ready && !activeDraft && currentLeagueStatus === 'setup' && isCommissioner
    const canStartRookie = ready && !activeDraft && currentLeagueStatus === 'offseason' && isCommissioner
    const canStart = canStartAuction || canStartRookie
    useUnsentFormUpdate(canStart && (draftTimerSeconds !== 60 || (canStartAuction
        ? nominationMode !== 'user_nominated'
        : rookieRounds !== 3 || rookieTimerExpiryBehavior !== 'auto_pick')), 'draft launch options')
    const startLabel = canStartAuction
        ? `Start auction draft, ${draftTimerSeconds} second timer, ${NOMINATION_ORDER_MODE_LABELS[nominationMode]} nomination order`
        : `Start rookie draft, ${rookieRounds} rounds, ${draftTimerSeconds} second timer, ${ROOKIE_TIMER_EXPIRY_BEHAVIOR_LABELS[rookieTimerExpiryBehavior]} timeout behavior`

    return (
        <ScrollView contentContainerStyle={{ ...PANEL_SCROLL, paddingInline: padX }}>
            <ActiveDraftErrorNotice activeDraftError={activeDraftError} onRetryActiveDraft={onRetryActiveDraft} />
            <ActiveDraftEntry
                activeDraft={activeDraft}
                activeDraftLoading={activeDraftLoading}
                leagueStatus={currentLeagueStatus}
                isCommissioner={isCommissioner}
                draftLoading={draftLoading}
                draftChanging={draftChanging}
                onJoinDraft={onJoinDraft}
                onReseedRookiePicks={onReseedRookiePicks}
            />
            {ready && !activeDraft && currentLeagueStatus === 'offseason' && <RookiePreparationEntry />}
            {canStart ? (
                <div className={panelStyles.panelCard}>
                    <span className={panelStyles.panelTitle}>{canStartAuction ? 'Auction setup' : 'Rookie draft setup'}</span>
                    <span className={panelStyles.nominationModeLabel}>Timer</span>
                    <DraftTimerControl
                        selectedValue={draftTimerSeconds}
                        onSelect={onDraftTimerSecondsChange}
                        groupLabel={canStartAuction ? 'Auction draft timer' : 'Rookie draft timer'}
                        rookie={canStartRookie}
                        onValidityChange={setTimerValid}
                    />
                    <DraftRuleChips auction={canStartAuction}
                        nominationMode={nominationMode} onNominationModeChange={onNominationModeChange}
                        rookieRounds={rookieRounds} onRookieRoundsChange={onRookieRoundsChange}
                        rookieTimerExpiryBehavior={rookieTimerExpiryBehavior} onRookieTimerExpiryBehaviorChange={onRookieTimerExpiryBehaviorChange} />
                    <Button
                        title={canStartAuction ? 'Start Auction Draft' : 'Start Rookie Draft'}
                        onClick={canStartAuction ? onStartDraft : onStartRookieDraft}
                        disabled={draftLoading || draftChanging || !timerValid}
                        aria-label={startLabel}
                    />
                </div>
            ) : ready && !activeDraft && currentLeagueStatus !== 'offseason' ? <span className={panelStyles.meta}>No live draft.</span> : null}
            {children}
        </ScrollView>
    )
}
