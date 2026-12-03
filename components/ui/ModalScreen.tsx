import type { ReactNode } from 'react'
import { Platform, StyleSheet, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { colors } from '@/constants/tokens'
import { PageHeader } from './Page'

export function ModalScreen({
    title,
    onBack,
    backLabel = 'Back',
    showTitle = true,
    divider = true,
    actions,
    children,
}: {
    title: string
    onBack: () => void
    backLabel?: string
    showTitle?: boolean
    divider?: boolean
    actions?: ReactNode
    children: ReactNode
}) {
    const header = <PageHeader title={title} onBack={onBack} backLabel={backLabel} actions={actions} showTitle={showTitle} divider={divider} titleIsPageHeading />

    if (Platform.OS === 'web') {
        return <View style={styles.container}>{header}{children}</View>
    }
    return (
        <SafeAreaView style={styles.container} edges={['bottom']}>
            {header}
            {children}
        </SafeAreaView>
    )
}

const styles = StyleSheet.create({
    container: { flex: 1, backgroundColor: colors.bgScreen },
})
