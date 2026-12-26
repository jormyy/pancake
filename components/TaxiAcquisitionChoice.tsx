import { SwitchRow } from '@/components/ui/SwitchRow'
import styles from './TaxiAcquisitionChoice.module.css'

export function TaxiAcquisitionChoice({ value, onChange, disabled = false, label = 'Acquire directly into taxi' }: {
    value: boolean
    onChange: (value: boolean) => void
    disabled?: boolean
    label?: string
}) {
    return <div className={styles.root}>
        <SwitchRow accessibilityLabel={label} value={value} onValueChange={onChange} disabled={disabled}>
            <span className={styles.label}>{label}</span>
        </SwitchRow>
        <span className={styles.meta}>Once a player leaves your taxi, they cannot return.</span>
    </div>
}
