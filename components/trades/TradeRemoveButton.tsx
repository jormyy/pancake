import styles from './TradeRemoveButton.module.css'

export function TradeRemoveButton({ label, testID, onPress }: { label: string; testID: string; onPress: () => void }) {
    return (
        <button type="button" className={styles.button} onClick={onPress} aria-label={`Remove ${label} from trade`} data-testid={testID} id={testID}>
            <span className={styles.text}>Remove</span>
        </button>
    )
}
