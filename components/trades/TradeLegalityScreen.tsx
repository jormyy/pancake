import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { useRef, type ComponentProps, type ReactNode, type RefObject } from 'react'
import { ErrorBanner, PageHeader } from '@/components/ui'
import { colors, controlSize, radii, spacing, textStyles } from '@/constants/tokens'
import { isTradeRosterLegal } from '@/lib/trade-legality-step'
import { tradeRosterReasons } from '@/lib/trade-roster-status'
import type { Trade, TradeRosterPreview } from '@/lib/trades'
import { TradeCard } from './TradeCard'
import { TradeRosterPlanEditor } from './TradeRosterPlanEditor'

const sendBlockMessages = {
    offline: 'You’re offline. Reconnect to send.',
    closed: 'Trading is closed in this league.',
    unavailable: 'Unavailable players or picks',
}

export function TradeLegalityScreen({ trade, memberId, teams, loading, sendBlock, saving, error, onRetry, onClose, onSubmit, mode, editor, retrying = false, scrollPosition, value }: {
    trade: Trade
    memberId: string
    teams: TradeRosterPreview[]
    loading: boolean
    sendBlock?: keyof typeof sendBlockMessages
    saving: boolean
    error: string | null
    onRetry: () => void
    onClose: () => void
    onSubmit: () => void
    retrying?: boolean
    scrollPosition?: RefObject<number>
    mode: 'propose' | 'accept'
    editor: ComponentProps<typeof TradeRosterPlanEditor>
    value?: ReactNode
}) {
    const scrollRef = useRef<ScrollView>(null)
    const own = teams.find(team => team.memberId === memberId)
    const legal = isTradeRosterLegal(own)
    const ready = !loading && !sendBlock && !saving && (retrying || !error && legal)
    const action = mode === 'propose' ? 'Send' : 'Accept'
    return <View style={styles.root} testID="trade-legality-screen">
        <PageHeader title="Review trade" onBack={onClose} backLabel="Close trade review"
            actions={<Pressable onPress={onSubmit} disabled={!ready} style={[styles.submit, !ready && styles.disabled]}
                accessibilityRole="button" accessibilityLabel={action} accessibilityState={{ disabled: !ready, busy: saving }} aria-busy={saving}
                testID={mode === 'propose' ? 'trade-confirm-submit' : 'trade-confirm-accept'}>
                <Text style={[textStyles.rowTitle, { color: ready ? colors.textWhite : colors.textDisabled }]} numberOfLines={1}>{saving ? `${mode === 'propose' ? 'Sending' : 'Accepting'}…` : action}</Text>
            </Pressable>} />
        <ScrollView ref={scrollRef} contentContainerStyle={styles.content} scrollEventThrottle={16}
            onScroll={event => { if (scrollPosition) scrollPosition.current = event.nativeEvent.contentOffset.y }}
            onContentSizeChange={() => { if (scrollPosition) scrollRef.current?.scrollTo({ y: scrollPosition.current, animated: false }) }}>
            <TradeCard trade={trade} myMemberId={memberId} tab="offers" acting={saving} reviewMode={mode}
                onAccept={onSubmit} onReject={onClose} onVeto={onClose} onWithdraw={onClose} onUndoAcceptance={onClose} onAnalyze={onClose} />
            {value}
            <View style={styles.status} accessibilityLiveRegion="polite" testID="trade-roster-status">
                <Text style={[textStyles.rowTitle, { color: sendBlock ? colors.dangerDark : loading ? colors.textSecondary : legal ? colors.successDark : colors.dangerDark }]}>
                    {sendBlock ? sendBlockMessages[sendBlock] : loading ? 'Checking roster…' : legal ? 'Valid roster' : 'Invalid roster'}
                </Text>
                {sendBlock === 'unavailable' ? <Text style={textStyles.meta}>• Close this review and remove them before you send.</Text>
                    : !sendBlock && !loading && !legal && own ? tradeRosterReasons(own).map(reason => <Text key={reason} numberOfLines={1} style={textStyles.meta}>• {reason}</Text>) : null}
            </View>
            {error ? <ErrorBanner message={error} onRetry={onRetry} /> : null}
            <TradeRosterPlanEditor {...editor} preview={own} disabled={saving || !own} />
        </ScrollView>
    </View>
}

const styles = StyleSheet.create({
    submit: { flexShrink: 0, minHeight: controlSize.minTouch, minWidth: controlSize.minTouch + spacing['5xl'] + spacing.lg, paddingHorizontal: spacing.lg, borderRadius: radii.md, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
    disabled: { backgroundColor: colors.bgMuted },
    root: { flex: 1, minHeight: 0, backgroundColor: colors.bgScreen },
    content: { width: '100%', maxWidth: 900, alignSelf: 'center', padding: spacing.lg, gap: spacing.lg },
    status: { padding: spacing.lg, gap: spacing.xs, backgroundColor: colors.bgCard, borderRadius: radii.lg },
})
