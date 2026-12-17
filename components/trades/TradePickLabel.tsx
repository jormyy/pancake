import { StyleSheet, Text } from 'react-native'
import { colors, fontWeight, typeScale } from '@/constants/tokens'
import { tradePickLabelParts, tradePickSpokenLabel, type TradePickContext } from '@/lib/trade-pick-label'
import { pickSlotText } from '@/components/PickSlotText'
import type { TradePickItem } from '@/lib/trades'

export function TradePickLabel({ pick, context, showDirection = true, lines = 1 }: { pick: TradePickItem; context?: TradePickContext; showDirection?: boolean; lines?: number }) {
    const { name, rest } = tradePickLabelParts(pick, context, showDirection)
    return (
        <Text style={styles.label} accessibilityLabel={tradePickSpokenLabel(pick, context, showDirection)} numberOfLines={lines}>
            {name}{pickSlotText(pick)}{rest}
        </Text>
    )
}

const styles = StyleSheet.create({
    label: { ...typeScale.small, color: colors.textPrimary, fontWeight: fontWeight.semibold, flexShrink: 1, minWidth: 0 },
})
