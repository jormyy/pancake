import { layout, spacing } from '@/constants/tokens'

/**
 * The League panels' scroll content box. ScreenStatusScrollView reads its padding to keep room for the status notice,
 * so it stays a React Native style until that scroll view takes classes.
 */
export const PANEL_SCROLL = {
    paddingTop: spacing.md,
    paddingBottom: spacing.md,
    gap: spacing.md,
    width: '100%',
    maxWidth: layout.formMaxWidth + 2 * layout.pagePadX.regular,
    alignSelf: 'center',
} as const

export const PANEL_SCROLL_COMPACT_LANDSCAPE = { paddingBottom: spacing['5xl'] } as const
