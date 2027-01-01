import { Button } from '@/components/ui/Button'
import styles from './TradeDetailsPanel.module.css'

export function ChangedOffer({ onReopen }: { onReopen: () => void }) {
    return <div className={styles.note}>
        <span className={styles.noteText} role="status">This offer changed. Reopen it to see the current version.</span>
        <Button title="Reopen offer" onClick={onReopen} />
    </div>
}
