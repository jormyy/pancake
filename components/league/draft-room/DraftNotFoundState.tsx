import { Button } from '@/components/ui/Button'
import styles from './DraftNotFoundState.module.css'

export function DraftNotFoundState({ onBack }: { onBack: () => void }) {
    return (
        <div className={styles.container}>
            <span role="heading" aria-level={1} className={styles.title}>Draft not found</span>
            <span className={styles.description}>This draft is no longer available.</span>
            <Button title="Back to League" onClick={onBack} />
        </div>
    )
}
