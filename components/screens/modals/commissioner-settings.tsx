import { FuturePickYearsSetting } from '@/components/commissioner/FuturePickYearsSetting'
import { NotificationAnnouncementComposer } from '@/components/settings/NotificationAnnouncementComposer'
import { useWindowDimensions } from '@/lib/window-dimensions'

import type { ReactNode } from 'react'
import type { TradeVetoMode, WaiverMode } from '@/lib/league'
import { colors } from '@/constants/tokens'
import { cx } from '@/lib/cx'
import { ScrollArea } from '@/components/ui/ScrollArea'
import { TextField } from '@/components/ui/TextField'
import {
    ARCHIVE_LEAGUE_DESCRIPTION,
    type CommissionerAction,
} from '@/lib/commissioner-settings-policy'
import { LINEUP_SLOT_TYPES } from '@pancake/core'
import styles from '@/components/commissioner/settings.module.css'
import { EmptyState } from '@/components/EmptyState'
import { ModalScreen } from '@/components/ui/ModalScreen'
import { ErrorBanner, usePageMetrics } from '@/components/ui'
import {
    useCommissionerSettingsController,
} from '@/hooks/use-commissioner-settings-controller'
import { COMMISSIONER_SCORING_FIELDS } from '@/lib/commissioner-settings-fields'

const SLOT_TYPES = LINEUP_SLOT_TYPES

export default function CommissionerSettingsScreen() {
    const { width, height } = useWindowDimensions()
    const compactLandscape = width >= 600 && height < 500
    const compactMobile = width <= 400
    const { padX } = usePageMetrics()
    const {
        adjustSlot, authorityReady, busyAction, draft, hasDraft, handleAddCountOverride, handleDeleteLeague,
        handleFaabOverride, isCommissioner, lifecycle, loadError, loadState, lowerPriorityActions,
        members, playoffCalendar, playoffFitMessage, playoffFitStatus, playoffRoundsNeedReview, navigateBack, overrideAdds, overrideFaab, overrideMemberId,
        overrideSaving, retryLoad, save, saving, setOverrideAdds, setOverrideFaab,
        setOverrideMemberId, tradeVetoModeDescription, updateField, updateScoring,
    } = useCommissionerSettingsController()
    const {
        timezone, scoring, slots, rosterSize, irSlots, taxiSlots, auctionBudget, playoffWeek,
        weeklyAddLimit, waiverMode, faabBudget, tradeVetoMode, tradeVetoWindowHours,
        tradeVetoThresholdPercent, tradeDeadline, playoffRoundWeeks,
    } = draft

    const saveAction = loadState === 'ready' || loadState === 'loading' ? (
                <button
                    type="button"
                    className={styles.headerSave}
                    onClick={save}
                    disabled={saving || !authorityReady || loadState !== 'ready'}
                    aria-label="Save league settings"
                    aria-disabled={saving || !authorityReady || loadState !== 'ready'}
                    aria-busy={saving}
                >
                    <span className={styles.headerSaveText}>{saving ? 'Saving…' : 'Save'}</span>
                </button>
    ) : null
    const frame = (children: ReactNode) => (
        <ModalScreen title="League Settings" onBack={navigateBack} backLabel="Back to league settings" actions={saveAction}>
            {children}
        </ModalScreen>
    )

    if ((!hasDraft && loadState !== 'ready') || loadState === 'unauthorized') {

        return <>
            {frame(<div className={styles.loadingFrame} aria-busy={loadState === 'loading'}>
                {loadState === 'error' ? <ErrorBanner message={`${loadError ?? 'Could not load league settings.'} Tap to retry.`} onRetry={retryLoad} /> : null}
                {loadState === 'unauthorized' || loadState === 'error' ? (
                    <EmptyState fullScreen={false}
                        message={loadState === 'unauthorized' ? 'Commissioner access required' : 'Settings unavailable'}
                        description={loadState === 'unauthorized' ? 'Only league commissioners can manage these settings.' : 'League controls will appear when the current configuration is ready.'} />
                ) : null}
            </div>)}
        </>
    }

    function renderAction(action: CommissionerAction, grid = false) {

        const color = action.intent === 'danger' ? colors.danger : colors.primaryDark
        const accessibilityLabel = action.description ? `${action.label}. ${action.description}` : action.label
        const button = (
            <button
                type="button"
                key={`${action.id}:${action.label}`}
                className={cx(styles.actionButton, grid && !action.description && styles.actionButtonGrid)}
                style={{ borderColor: color }}
                onClick={action.onPress}
                disabled={busyAction !== null || !authorityReady}
                aria-label={accessibilityLabel}
                aria-disabled={busyAction !== null || !authorityReady}
            >
                <span className={styles.actionButtonText} style={{ color }}>{action.label}</span>
            </button>
        )
        if (!action.description) return button
        return (
            <div key={`${action.id}:${action.label}`} className={cx(styles.actionWrap, grid && styles.actionButtonGrid)}>
                {button}
                <span className={styles.actionDescription}>{action.description}</span>
            </div>
        )
    }

    return (
        <>
            {frame(
                <ScrollArea
                    busy={!authorityReady}
                    contentClassName={cx(styles.scroll, compactLandscape && styles.scrollCompact)}
                    contentStyle={{ paddingHorizontal: padX }}
                >
                    {loadState === 'error' ? <ErrorBanner message={`${loadError ?? 'Could not load league settings.'} Tap to retry.`} onRetry={retryLoad} /> : null}
                    <div className={cx(styles.lifecycleCard, compactLandscape && styles.lifecycleCardCompact)}>
                        <div className={styles.lifecycleCopy}>
                            <span className={styles.lifecycleTitle}>{lifecycle.label}</span>
                        </div>
                        <div className={cx(styles.lifecycleActions, compactLandscape && styles.lifecycleActionsCompact)}>
                            {lifecycle.actions.map((action) => renderAction(action, true))}
                        </div>
                    </div>

                    <span className={styles.sectionTitle} role="heading" aria-level={2}>Timezone</span>
                    <div className={styles.card}>
                        <div className={styles.row}>
                            <span className={styles.rowLabel}>League timezone</span>
                            <TextField
                                className={cx(styles.scoreInput, styles.scoreInputWide)}
                                accessibilityLabel="League timezone"
                                value={timezone ?? 'America/Los_Angeles'}
                                placeholder="America/Los_Angeles"
                                autoCapitalize="none"
                                autoCorrect={false}
                                editable={authorityReady && !saving}
                                onChangeText={value => updateField('timezone', value)}
                            />
                        </div>
                        <span className={styles.actionDescription}>Waiver runs occur at local midnight. All times and day boundaries follow this timezone.</span>
                    </div>
                    <NotificationAnnouncementComposer />
                    <span className={styles.sectionTitle} role="heading" aria-level={2}>Scoring</span>
                    <div className={styles.card}>
                        {COMMISSIONER_SCORING_FIELDS.map(({ key, label }, i) => (
                            <div
                                key={key}
                                className={cx(styles.row, i < COMMISSIONER_SCORING_FIELDS.length - 1 && styles.rowBorder)}
                            >
                                <span className={styles.rowLabel}>{label}</span>
                                <TextField
                                    className={styles.scoreInput}
                                    accessibilityLabel={`${label} weight`}
                                    value={scoring[key] ?? ''}
                                    onChangeText={(v) => {
                                        if (/^-?\d*\.?\d*$/.test(v) || v === '-') {
                                            updateScoring(key, v)
                                        }
                                    }}
                                    keyboardType="default"
                                    selectTextOnFocus
                                />
                            </div>
                        ))}
                    </div>

                    <span className={styles.sectionTitle} role="heading" aria-level={2}>Lineup slots</span>
                    <div className={styles.card}>
                        {SLOT_TYPES.map((type, i) => (
                            <div
                                key={type}
                                className={cx(styles.row, i < SLOT_TYPES.length - 1 && styles.rowBorder)}
                            >
                                <span className={styles.rowLabel}>{type}</span>
                                <div className={styles.stepper}>
                                    <button
                                        type="button"
                                        className={styles.stepBtn}
                                        onClick={() => adjustSlot(type, -1)}
                                        aria-label={`Decrease ${type} slots`}
                                    >
                                        <span className={styles.stepBtnText}>−</span>
                                    </button>
                                    <span className={styles.stepValue}>{slots[type] ?? 0}</span>
                                    <button
                                        type="button"
                                        className={styles.stepBtn}
                                        onClick={() => adjustSlot(type, 1)}
                                        aria-label={`Increase ${type} slots`}
                                    >
                                        <span className={styles.stepBtnText}>+</span>
                                    </button>
                                </div>
                            </div>
                        ))}
                    </div>

                    <span className={styles.sectionTitle} role="heading" aria-level={2}>General</span>
                    <div className={styles.card}>
                        {[
                            { label: 'Active Roster Size', value: rosterSize, set: (value: string) => updateField('rosterSize', value) },
                            { label: 'IR Slots', value: irSlots, set: (value: string) => updateField('irSlots', value) },
                            { label: 'Taxi Squad Slots', value: taxiSlots, set: (value: string) => updateField('taxiSlots', value) },
                            {
                                label: 'Auction Budget ($)',
                                value: auctionBudget,
                                set: (value: string) => updateField('auctionBudget', value),
                            },
                            {
                                label: 'Weekly Add Limit (0 = unlimited)',
                                value: weeklyAddLimit,
                                set: (value: string) => updateField('weeklyAddLimit', value),
                            },
                            {
                                label: 'FAAB Starting Budget',
                                value: faabBudget,
                                set: (value: string) => updateField('faabBudget', value),
                            },
                        ].map(({ label, value, set }, i, arr) => (
                            <div
                                key={label}
                                className={cx(styles.row, i < arr.length - 1 && styles.rowBorder)}
                            >
                                <span className={styles.rowLabel}>{label}</span>
                                <TextField
                                    className={styles.scoreInput}
                                    accessibilityLabel={label}
                                    value={value}
                                    onChangeText={set}
                                    keyboardType="numeric"
                                    selectTextOnFocus
                                />
                            </div>
                        ))}
                        <div className={cx(styles.row, styles.rowBorder)}>
                            <span className={styles.rowLabel}>Waiver Mode</span>
                            <div className={styles.segmentRow}>
                                {(['faab', 'rolling'] as WaiverMode[]).map((mode) => {
                                    const active = waiverMode === mode
                                    return (
                                        <button
                                            type="button"
                                            key={mode}
                                            className={cx(styles.segmentButton, active && styles.segmentButtonActive)}
                                            onClick={() => updateField('waiverMode', mode)}
                                        >
                                            <span className={cx(styles.chipText, active && styles.chipTextActive)}>
                                                {mode === 'faab' ? 'FAAB' : 'Rolling'}
                                            </span>
                                        </button>
                                    )
                                })}
                            </div>
                        </div>
                    </div>

                    <span className={styles.sectionTitle} role="heading" aria-level={2}>League and taxi rules</span>
                    <div className={styles.card}>
                        {[
                            { label: 'Team Limit', value: draft.teamLimit ?? '10', set: (value: string) => updateField('teamLimit', value) },
                            { label: 'Taxi Tenure (seasons)', value: draft.taxiMaxSeasons ?? '', set: (value: string) => updateField('taxiMaxSeasons', value) },
                        ].map(({ label, value, set }) => <div key={label} className={styles.row}>
                            <span className={styles.rowLabel}>{label}</span>
                            <TextField className={styles.scoreInput} accessibilityLabel={label} value={value} onChangeText={set} keyboardType="numeric" />
                        </div>)}

                        <button type="button" role="checkbox" aria-checked={draft.allowInactiveTrades ?? false}
                            onClick={() => updateField('allowInactiveTrades', !draft.allowInactiveTrades)} className={cx(styles.row, styles.pressableRow)}>
                            <span className={styles.rowLabel}>Allow IR and taxi trades</span><span className={styles.rowValue}>{draft.allowInactiveTrades ? 'On' : 'Off'}</span>
                        </button>
                        <span className={styles.settingHint}>Team count locks after setup. Taxi rules apply at acquisition and season rollover. Expired tenure promotes the player; roster overflow needs resolution.</span>
                    </div>

                    <FuturePickYearsSetting disabled={!authorityReady || saving || busyAction !== null} />

                    <span className={styles.sectionTitle} role="heading" aria-level={2}>Playoffs</span>
                    <div className={styles.card}>
                        <span className={styles.settingHint} role={playoffFitStatus === 'fit' ? undefined : 'alert'}>{playoffFitMessage}</span>
                        {playoffRoundsNeedReview && (
                            <span className={styles.settingHint}>
                                The team count changed. Review the round lengths and total before starting a draft or generating the schedule.
                            </span>
                        )}
                        {[
                            { label: 'Playoff Start Week', value: playoffWeek, set: (value: string) => updateField('playoffWeek', value) },
                            { label: 'Playoff Entrants', value: draft.playoffEntrants ?? '', set: (value: string) => updateField('playoffEntrants', value) },
                            { label: 'Playoff Rounds', value: draft.playoffRoundCount ?? '', set: (value: string) => {
                                updateField('playoffRoundCount', value)
                                if (/^[1-9][0-9]*$/.test(value) && Number(value) === Math.ceil(Math.log2(Number(draft.playoffEntrants)))) updateField('playoffRoundWeeks', Array.from({ length: Number(value) }, (_, index) => playoffRoundWeeks[index] ?? '1'))
                            } },
                            ...playoffRoundWeeks.map((_, index) => `Round ${index + 1} Weeks`).map((label, index) => ({
                                label,
                                value: playoffRoundWeeks[index] ?? '',
                                set: (value: string) => updateField('playoffRoundWeeks',
                                    Array.from({ length: playoffRoundWeeks.length }, (_, round) => round === index ? value : playoffRoundWeeks[round] ?? '')),
                            })),
                        ].map(({ label, value, set }) => (
                            <div key={label} className={cx(styles.row, styles.rowBorder)}>
                                <span className={styles.rowLabel}>{label}</span>
                                <TextField className={styles.scoreInput} accessibilityLabel={label} value={value}
                                    onChangeText={set} keyboardType="numeric" selectTextOnFocus />
                            </div>
                        ))}
                    </div>

                    <span className={styles.sectionTitle} role="heading" aria-level={2}>Skipped weeks (Pacific)</span>
                    <div className={styles.card}>
                        <span className={styles.settingHint}>Skipped weeks have no scores or records. Saved skips cannot be restored. Playoff seeds lock this control.</span>
                        {(playoffCalendar?.ranges ?? []).filter((week) => week.week_number < Number(playoffWeek)).map((week) => {
                            const skipped = draft.skippedWeeks?.includes(week.week_number) ?? false
                            return <button type="button" key={week.week_number} role="checkbox" aria-checked={skipped} className={cx(styles.row, styles.pressableRow)}
                                onClick={() => updateField('skippedWeeks', skipped ? (draft.skippedWeeks ?? []).filter((value) => value !== week.week_number) : [...draft.skippedWeeks ?? [], week.week_number].sort((a, b) => a - b))}>
                                <span className={styles.rowLabel}>Week {week.week_number}: {week.week_start}–{week.week_end} PT</span>
                                <span className={styles.rowValue}>{skipped ? 'Skipped' : 'Play'}</span>
                            </button>
                        })}
                    </div>

                    <span className={styles.sectionTitle} role="heading" aria-level={2}>Trade deadline</span>
                    <div className={styles.card}>
                        <div className={cx(styles.row, styles.rowBorder)}>
                            <span className={styles.rowLabel}>Deadline (month/day)</span>
                            <TextField
                                className={styles.scoreInput}
                                value={tradeDeadline}
                                onChangeText={(value) => updateField('tradeDeadline', value)}
                                placeholder="None"
                                placeholderTextColor={colors.inputPlaceholder}
                                accessibilityLabel="Trade deadline, month and day"
                                selectTextOnFocus
                            />
                        </div>
                        <span className={styles.settingHint}>
                            Repeats every season. Trades lock after this day and reopen once a champion is crowned. Leave blank for no deadline.
                        </span>
                    </div>

                    <span className={styles.sectionTitle} role="heading" aria-level={2}>Trade veto</span>
                    <div className={styles.card}>
                        <div className={cx(styles.row, styles.rowBorder, compactMobile && styles.rowStacked)}>
                            <span className={styles.rowLabel}>Veto Mode</span>
                            <div className={cx(styles.segmentRow, compactMobile && styles.segmentRowCompact)}>
                                {([
                                    { value: 'member_vote', label: 'Members' },
                                    { value: 'commissioner', label: 'Commish' },
                                    { value: 'disabled', label: 'Off' },
                                ] as { value: TradeVetoMode; label: string }[]).map((mode) => {
                                    const active = tradeVetoMode === mode.value
                                    return (
                                        <button
                                            type="button"
                                            key={mode.value}
                                            className={cx(styles.segmentButton, compactMobile && styles.segmentButtonCompact, active && styles.segmentButtonActive)}
                                            onClick={() => updateField('tradeVetoMode', mode.value)}
                                        >
                                            <span className={cx(styles.chipText, active && styles.chipTextActive)}>
                                                {mode.label}
                                            </span>
                                        </button>
                                    )
                                })}
                            </div>
                        </div>
                        <span className={styles.settingHint}>{tradeVetoModeDescription}</span>
                        <div className={cx(styles.row, styles.rowBorder)}>
                            <span className={styles.rowLabel}>Veto Window Hours</span>
                            <TextField
                                className={styles.scoreInput}
                                value={tradeVetoWindowHours}
                                onChangeText={(value) => updateField('tradeVetoWindowHours', value)}
                                keyboardType="numeric"
                                selectTextOnFocus
                            />
                        </div>
                        <div className={styles.row}>
                            <span className={styles.rowLabel}>Member Threshold %</span>
                            <TextField
                                className={styles.scoreInput}
                                value={tradeVetoThresholdPercent}
                                onChangeText={(value) => updateField('tradeVetoThresholdPercent', value)}
                                keyboardType="numeric"
                                selectTextOnFocus
                            />
                        </div>
                    </div>

                    <span className={styles.sectionTitle} role="heading" aria-level={2}>Transaction overrides</span>
                    <div className={styles.card}>
                        <div className={styles.memberChipRow}>
                            {members.map((member) => {
                                const active = overrideMemberId === member.id
                                return (
                                    <button
                                        type="button"
                                        key={member.id}
                                        className={cx(styles.memberChip, active && styles.memberChipActive)}
                                        onClick={() => setOverrideMemberId(member.id)}
                                    >
                                        <span className={cx(styles.chipText, active && styles.chipTextActive)}>
                                            {member.team_name ?? 'Unnamed'}
                                        </span>
                                    </button>
                                )
                            })}
                        </div>
                        <div className={styles.overrideRow}>
                            <TextField
                                className={styles.overrideInput}
                                value={overrideFaab}
                                onChangeText={setOverrideFaab}
                                keyboardType="numeric"
                                placeholder="FAAB balance"
                                placeholderTextColor={colors.inputPlaceholder}
                            />
                            <button type="button" className={styles.overrideButton} onClick={handleFaabOverride} disabled={overrideSaving || !authorityReady}>
                                <span className={cx(styles.chipText, styles.chipTextActive)}>Set FAAB</span>
                            </button>
                        </div>
                        <div className={styles.overrideRow}>
                            <TextField
                                className={styles.overrideInput}
                                value={overrideAdds}
                                onChangeText={setOverrideAdds}
                                keyboardType="numeric"
                                placeholder="Weekly adds used"
                                placeholderTextColor={colors.inputPlaceholder}
                            />
                            <button type="button" className={styles.overrideButton} onClick={handleAddCountOverride} disabled={overrideSaving || !authorityReady}>
                                <span className={cx(styles.chipText, styles.chipTextActive)}>Set Adds</span>
                            </button>
                        </div>
                    </div>

                    <span className={styles.sectionTitle} role="heading" aria-level={2}>Commissioner actions</span>
                    {lowerPriorityActions.map((action) => renderAction(action))}

                    {isCommissioner ? (
                        <>
                            <span className={styles.sectionTitle} role="heading" aria-level={2}>Danger zone</span>
                            {renderAction({
                                id: 'delete-league',
                                label: 'Archive League',
                                intent: 'danger',
                                onPress: handleDeleteLeague,
                                description: ARCHIVE_LEAGUE_DESCRIPTION,
                            })}
                        </>
                    ) : null}
                </ScrollArea>,
            )}
        </>
    )
}
