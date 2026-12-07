import { componentTokens, layout } from '@/constants/tokens'

export const MATCHUP_AVATAR_FRAME = 34

export function compactPlayerTextWidth(viewportWidth: number): number {
    const rowWidth = viewportWidth - 2 * layout.pagePadX.compact
    const sideWidth = (rowWidth - componentTokens.matchupRow.compactSlotWidth) / 2
    const scoreFootprint = componentTokens.matchupRow.compactScoreTargetWidth
        - componentTokens.matchupRow.compactScoreHitInset
        - componentTokens.matchupRow.compactScoreTextInset
    const playerBlockWidth = sideWidth - componentTokens.matchupRow.compactPaddingHorizontal
        - componentTokens.matchupRow.compactScoreGap - scoreFootprint
    return playerBlockWidth - MATCHUP_AVATAR_FRAME - componentTokens.matchupRow.compactAvatarGap
}
