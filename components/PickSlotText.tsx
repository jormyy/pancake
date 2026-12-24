import { pickSlot, type PickSlots } from '@/lib/picks'
import styles from './PickSlotText.module.css'

// Drawn inside a pick's label so it inherits the label's size, and left out entirely when a pick has no slot;
// the parent's accessibility label speaks the slot.
export function pickSlotText(pick: PickSlots, leading = ' ') {
    const slot = pickSlot(pick)
    return slot ? <span className={styles.slot}>{leading}{slot.text}</span> : null
}
