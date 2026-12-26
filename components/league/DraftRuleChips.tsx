import { DraftChips, NOMINATION_ORDER_CHIPS, ROOKIE_ROUND_CHIPS, ROOKIE_TIMER_EXPIRY_CHIPS, rookieRoundChipLabel } from '@/components/league/DraftChips'
import panelStyles from '@/components/league/draftPanel.module.css'
import type { NominationOrderMode, RookieTimerExpiryBehavior } from '@/lib/draft'
import type { RookieRoundOption } from '@/lib/draft-options'

export function DraftRuleChips({
    auction, mock = false,
    nominationMode, onNominationModeChange,
    rookieRounds, onRookieRoundsChange,
    rookieTimerExpiryBehavior, onRookieTimerExpiryBehaviorChange,
}: {
    auction: boolean
    mock?: boolean
    nominationMode: NominationOrderMode
    onNominationModeChange: (value: NominationOrderMode) => void
    rookieRounds: RookieRoundOption
    onRookieRoundsChange: (value: RookieRoundOption) => void
    rookieTimerExpiryBehavior: RookieTimerExpiryBehavior
    onRookieTimerExpiryBehaviorChange: (value: RookieTimerExpiryBehavior) => void
}) {
    const rookie = mock ? 'Mock rookie' : 'Rookie'
    if (auction) return <>
        <span className={panelStyles.nominationModeLabel}>Nomination order</span>
        <DraftChips options={NOMINATION_ORDER_CHIPS} selectedValue={nominationMode} onSelect={onNominationModeChange}
            groupLabel={mock ? 'Mock nomination order' : 'Nomination order'} />
    </>
    return <>
        <span className={panelStyles.nominationModeLabel}>Rookie rounds</span>
        <DraftChips options={ROOKIE_ROUND_CHIPS} selectedValue={rookieRounds} onSelect={onRookieRoundsChange}
            groupLabel={`${rookie} draft rounds`} accessibilityLabelForOption={rookieRoundChipLabel} />
        <span className={panelStyles.nominationModeLabel}>Timeout behavior</span>
        <DraftChips options={ROOKIE_TIMER_EXPIRY_CHIPS} selectedValue={rookieTimerExpiryBehavior} onSelect={onRookieTimerExpiryBehaviorChange}
            groupLabel={`${rookie} timeout behavior`} />
    </>
}
