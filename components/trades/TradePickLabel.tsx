import { cx } from '@/lib/cx'
import { tradePickLabelParts, tradePickSpokenLabel, type TradePickContext } from '@/lib/trade-pick-label'
import { pickSlotText } from '@/components/PickSlotText'
import type { TradePickItem } from '@/lib/trades'
import styles from './TradePickLabel.module.css'

export function TradePickLabel({ pick, context, showDirection = true, lines = 2 }: { pick: TradePickItem; context?: TradePickContext; showDirection?: boolean; lines?: number }) {
    const { name, rest } = tradePickLabelParts(pick, context, showDirection)
    return (
        <span className={cx(styles.label, lines === 1 ? styles.oneLine : styles.lines)} style={lines === 1 ? undefined : { WebkitLineClamp: lines }}
            aria-label={tradePickSpokenLabel(pick, context, showDirection)}>
            {name}{pickSlotText(pick)}{rest}
        </span>
    )
}
