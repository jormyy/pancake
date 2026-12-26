import { Card } from '@/components/ui/Card'
import { SectionBand } from '@/components/ui/SectionBand'
import { layout } from '@/constants/tokens'
import { cx } from '@/lib/cx'
import styles from './LeagueTabSkeleton.module.css'

const ROW_COUNT = 4
/** The Card's React Native style; Card still takes one. */
const CARD = { width: '100%', maxWidth: layout.formMaxWidth + 2 * layout.pagePadX.regular, alignSelf: 'center', overflow: 'hidden' } as const

export function LeagueTabSkeleton({ label }: { label: string }) {
    return (
        <div className={styles.content}>
            <Card padding="none" elevated="none" style={CARD}>
                <SectionBand label={label} />
                {Array.from({ length: ROW_COUNT }, (_, index) => (
                    <div key={index} className={cx(styles.row, index < ROW_COUNT - 1 && styles.divider)} aria-hidden>
                        <div className={styles.bar} />
                    </div>
                ))}
            </Card>
        </div>
    )
}
