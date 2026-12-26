import styles from './TradeRemoveButton.module.css'

export function TradeRemoveButton({ label, 'data-testid': testId, onClick }: { label: string; 'data-testid': string; onClick: () => void }) {
    return (
        <button type="button" className={styles.button} onClick={onClick} aria-label={`Remove ${label} from trade`} data-testid={testId} id={testId}>
            <span className={styles.text}>Remove</span>
        </button>
    )
}
