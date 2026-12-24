import { slotColor } from '@/constants/positions'
import { alpha } from '@/constants/tokens'
import styles from './PosTag.module.css'

export function PosTag({ position }: { position: string }) {
    const color = slotColor(position)
    return (
        <div data-testid="position-chip" className={styles.pill} style={{ backgroundColor: alpha(color, 0.13) }}>
            <span className={styles.label} style={{ color }}>{position}</span>
        </div>
    )
}
