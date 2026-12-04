import { Text } from 'react-native'
import { DraftChips, NOMINATION_ORDER_CHIPS, ROOKIE_ROUND_CHIPS, ROOKIE_TIMER_EXPIRY_CHIPS, rookieRoundChipLabel } from '@/components/league/DraftChips'
import { panelStyles } from '@/components/league/draftPanelStyles'
import type { NominationOrderMode, RookieTimerExpiryBehavior } from '@/lib/draft'
import type { RookieRoundOption } from '@/lib/draft-options'

// Nomination order for an auction; rounds and timeout behavior for a rookie draft. Shared by real and mock setup.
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
        <Text style={panelStyles.nominationModeLabel}>Nomination order</Text>
        <DraftChips options={NOMINATION_ORDER_CHIPS} selectedValue={nominationMode} onSelect={onNominationModeChange}
            groupLabel={mock ? 'Mock nomination order' : 'Nomination order'} />
    </>
    return <>
        <Text style={panelStyles.nominationModeLabel}>Rookie rounds</Text>
        <DraftChips options={ROOKIE_ROUND_CHIPS} selectedValue={rookieRounds} onSelect={onRookieRoundsChange}
            groupLabel={`${rookie} draft rounds`} accessibilityLabelForOption={rookieRoundChipLabel} />
        <Text style={panelStyles.nominationModeLabel}>Timeout behavior</Text>
        <DraftChips options={ROOKIE_TIMER_EXPIRY_CHIPS} selectedValue={rookieTimerExpiryBehavior} onSelect={onRookieTimerExpiryBehaviorChange}
            groupLabel={`${rookie} timeout behavior`} />
    </>
}
