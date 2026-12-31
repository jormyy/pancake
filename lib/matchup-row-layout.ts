import { componentTokens, layout, spacing } from '@/constants/tokens'

export const MATCHUP_AVATAR_FRAME = 34

// Match the point where the compact date strip drops its six gaps.
export function matchupPagePadding(viewportWidth: number, pagePadding: number): number {
    const day = componentTokens.daySelector
    const weekWidth = 7 * day.target + 6 * day.compact.gap
    return viewportWidth < weekWidth + 2 * pagePadding ? spacing.sm : pagePadding
}

export function compactPlayerTextWidth(viewportWidth: number): number {
    const row = componentTokens.matchupRow
    const rowWidth = viewportWidth - 2 * matchupPagePadding(viewportWidth, layout.pagePadX.compact)
    const sideWidth = (rowWidth - row.compactSlotWidth) / 2
    return sideWidth - row.compactPaddingHorizontal - row.compactScoreTargetWidth - MATCHUP_AVATAR_FRAME - row.compactAvatarGap
}
