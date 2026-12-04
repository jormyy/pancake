import { Fragment, type ReactNode } from 'react'
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, View } from 'react-native'
import { usePageMetrics } from '@/components/ui'
import { colors, layout, spacing, textStyles } from '@/constants/tokens'
import { useWebViewport } from '@/hooks/use-web-viewport'

/** True on short landscape screens, where a form's first fields share one row. */
export function useCompactFormLayout() {
    const { viewportWidth, viewportHeight } = useWebViewport()
    return viewportWidth > viewportHeight && viewportHeight < 520
}

// The scrolling, keyboard-aware body of a modal form. On compact landscape screens `rowFields` sit side by side.
export function ModalForm({ compact, rowFields, children, error }: {
    compact: boolean
    rowFields: ReactNode[]
    children?: ReactNode
    error?: string | null
}) {
    const { padX } = usePageMetrics()
    const fields = rowFields.map((field, index) => <Fragment key={index}>{field}</Fragment>)
    return (
        <KeyboardAvoidingView style={styles.flex1} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
            <ScrollView
                contentContainerStyle={[styles.inner, { paddingHorizontal: padX }, compact && styles.compactInner]}
                keyboardShouldPersistTaps="handled"
            >
                {compact ? <View style={styles.compactFormRow}>{fields}</View> : fields}
                {children}
                {error ? <Text style={styles.error}>{error}</Text> : null}
            </ScrollView>
        </KeyboardAvoidingView>
    )
}

export const modalFormStyles = StyleSheet.create({
    compactField: { flex: 1, minWidth: 0 },
})

const styles = StyleSheet.create({
    flex1: { flex: 1 },
    inner: {
        paddingTop: spacing.xl,
        paddingBottom: spacing['3xl'],
        gap: spacing.lg,
        width: '100%',
        maxWidth: layout.formMaxWidth + 2 * layout.pagePadX.regular,
        alignSelf: 'center',
    },
    compactInner: { paddingTop: spacing.md, paddingBottom: spacing.md, gap: spacing.sm },
    compactFormRow: { flexDirection: 'row', gap: spacing.md },
    error: { ...textStyles.body, color: colors.dangerDark },
})
