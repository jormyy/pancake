import { useState, type ReactNode } from 'react'
import { useUnsentFormUpdate } from '@/hooks/use-unsent-form-update'
import { View, Text } from 'react-native'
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
import { panelStyles } from '@/components/league/draftPanelStyles'
import { textStyles } from '@/constants/tokens'

export function DraftPanel({
    activeDraft,
    activeDraftLoading,
    currentLeagueStatus,
    isCommissioner,
    draftLoading,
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
        <ScrollView contentContainerStyle={[panelStyles.panelScroll, { paddingHorizontal: padX }]}>
            <ActiveDraftErrorNotice activeDraftError={activeDraftError} onRetryActiveDraft={onRetryActiveDraft} />
            <ActiveDraftEntry
                activeDraft={activeDraft}
                activeDraftLoading={activeDraftLoading}
                leagueStatus={currentLeagueStatus}
                isCommissioner={isCommissioner}
                draftLoading={draftLoading}
                onJoinDraft={onJoinDraft}
                onReseedRookiePicks={onReseedRookiePicks}
            />
            {canStart ? (
                <View style={panelStyles.panelCard}>
                    <Text style={panelStyles.panelTitle}>{canStartAuction ? 'Auction setup' : 'Rookie draft setup'}</Text>
                    <Text style={panelStyles.nominationModeLabel}>Timer</Text>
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
                        onPress={canStartAuction ? onStartDraft : onStartRookieDraft}
                        disabled={draftLoading || !timerValid}
                        accessibilityLabel={startLabel}
                    />
                </View>
            ) : ready && !activeDraft ? <Text style={textStyles.meta}>No live draft.</Text> : null}
            {children}
        </ScrollView>
    )
}
