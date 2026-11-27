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
import type { RookieTimerSelection } from '@/lib/draft-options'
import {
    DraftChips,
    DraftTimerControl,
    NOMINATION_ORDER_CHIPS,
    ROOKIE_ROUND_CHIPS,
    ROOKIE_TIMER_EXPIRY_CHIPS,
    rookieRoundChipLabel,
    type DraftControlProps,
} from '@/components/league/DraftChips'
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
    officialRookieTimerSeconds,
    officialRookieTimerSaved,
    onOfficialRookieTimerSecondsChange,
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
    officialRookieTimerSeconds?: RookieTimerSelection
    officialRookieTimerSaved?: RookieTimerSelection
    onOfficialRookieTimerSecondsChange: (value: RookieTimerSelection) => void
    children: ReactNode
}) {
    const { padX } = usePageMetrics()
    const [timerValid, setTimerValid] = useState(true)
    const ready = !activeDraftLoading && !activeDraftError
    const canStartAuction = ready && !activeDraft && currentLeagueStatus === 'setup' && isCommissioner
    const canStartRookie = ready && !activeDraft && currentLeagueStatus === 'offseason' && isCommissioner
    const canStart = canStartAuction || canStartRookie
    const officialTimer = canStartRookie && officialRookieTimerSeconds !== undefined
    const officialTimerChanged = officialTimer && officialRookieTimerSeconds !== officialRookieTimerSaved
    const officialUnlimited = officialTimer && officialRookieTimerSeconds === null
    useUnsentFormUpdate(canStart && ((officialTimer ? officialTimerChanged : draftTimerSeconds !== 60) || (canStartAuction
        ? nominationMode !== 'user_nominated'
        : rookieRounds !== 3 || rookieTimerExpiryBehavior !== 'auto_pick')), 'draft launch options')
    const startLabel = canStartAuction
        ? `Start auction draft, ${draftTimerSeconds} second timer, ${NOMINATION_ORDER_MODE_LABELS[nominationMode]} nomination order`
        : officialUnlimited
            ? `Start rookie draft, ${rookieRounds} rounds, unlimited time per pick`
            : `Start rookie draft, ${rookieRounds} rounds, ${officialTimer ? officialRookieTimerSeconds : draftTimerSeconds} second timer, ${ROOKIE_TIMER_EXPIRY_BEHAVIOR_LABELS[rookieTimerExpiryBehavior]} timeout behavior`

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
                    {officialTimer ? (
                        <>
                            <Text style={panelStyles.nominationModeLabel}>Pick timer</Text>
                            <DraftTimerControl
                                selectedValue={officialRookieTimerSeconds}
                                onSelect={onOfficialRookieTimerSecondsChange}
                                onSelectUnlimited={() => onOfficialRookieTimerSecondsChange(null)}
                                groupLabel="Pick timer"
                                rookie
                                official
                                onValidityChange={setTimerValid}
                            />
                            {officialTimerChanged ? (
                                <Text style={panelStyles.timerNote}>Starting the draft saves this pick timer for the league.</Text>
                            ) : null}
                        </>
                    ) : (
                        <>
                            <Text style={panelStyles.nominationModeLabel}>Timer</Text>
                            <DraftTimerControl
                                selectedValue={draftTimerSeconds}
                                onSelect={onDraftTimerSecondsChange}
                                groupLabel={canStartAuction ? 'Auction draft timer' : 'Rookie draft timer'}
                                rookie={canStartRookie}
                                onValidityChange={setTimerValid}
                            />
                        </>
                    )}
                    {canStartAuction ? (
                        <>
                            <Text style={panelStyles.nominationModeLabel}>Nomination order</Text>
                            <DraftChips
                                options={NOMINATION_ORDER_CHIPS}
                                selectedValue={nominationMode}
                                onSelect={onNominationModeChange}
                                groupLabel="Nomination order"
                            />
                        </>
                    ) : (
                        <>
                            <Text style={panelStyles.nominationModeLabel}>Rookie rounds</Text>
                            <DraftChips
                                options={ROOKIE_ROUND_CHIPS}
                                selectedValue={rookieRounds}
                                onSelect={onRookieRoundsChange}
                                groupLabel="Rookie draft rounds"
                                accessibilityLabelForOption={rookieRoundChipLabel}
                            />
                            {officialUnlimited ? (
                                <Text style={panelStyles.timerNote}>No pick clock. Each manager picks when ready; nothing is auto-picked or skipped.</Text>
                            ) : (
                                <>
                                    <Text style={panelStyles.nominationModeLabel}>Timeout behavior</Text>
                                    <DraftChips
                                        options={ROOKIE_TIMER_EXPIRY_CHIPS}
                                        selectedValue={rookieTimerExpiryBehavior}
                                        onSelect={onRookieTimerExpiryBehaviorChange}
                                        groupLabel="Rookie timeout behavior"
                                    />
                                </>
                            )}
                        </>
                    )}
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
