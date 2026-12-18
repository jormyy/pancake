import { StyleSheet, Text } from 'react-native'
import { colors, fontWeight } from '@/constants/tokens'
import { pickSlot, type PickSlots } from '@/lib/picks'

// Drawn inside a pick's label Text so it inherits the label's size, and left out entirely when a pick has no slot;
// the parent's accessibility label speaks the slot.
export function pickSlotText(pick: PickSlots, leading = ' ') {
    const slot = pickSlot(pick)
    return slot ? <Text style={styles.slot}>{leading}{slot.text}</Text> : null
}

const styles = StyleSheet.create({
    slot: { color: colors.textMuted, fontWeight: fontWeight.regular },
})
