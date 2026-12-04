import { StyleSheet } from 'react-native'
import { colors, spacing, table } from '@/constants/tokens'

// The ruled player list inside roster sheets: drop pickers, activation overflow and IR resolution.
export const sheetListStyles = StyleSheet.create({
    list: { borderTopWidth: 1, borderTopColor: colors.separator },
    row: {
        flexDirection: 'row',
        alignItems: 'center',
        minHeight: table.rowHeight,
        paddingVertical: spacing.sm,
        borderBottomWidth: 1,
        borderBottomColor: colors.separator,
        gap: spacing.md,
    },
    info: { flex: 1, minWidth: 0, gap: spacing.xxs },
})
