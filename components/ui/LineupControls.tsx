import { componentTokens } from '@/constants/tokens'
import { SwitchRow } from '@/components/ui/SwitchRow'
import styles from './LineupControls.module.css'

type Props = {
    automatic: boolean
    automaticDisabled?: boolean
    onAutomaticChange: (enabled: boolean) => void
}

export function LineupControls({ automatic, automaticDisabled, onAutomaticChange }: Props) {
    return (
        <SwitchRow accessibilityLabel="Keep lineup updated automatically" value={automatic} onValueChange={onAutomaticChange}
            disabled={automaticDisabled} style={{ gap: componentTokens.lineupControls.gap }}>
            <span className={styles.label}>Keep updated automatically</span>
        </SwitchRow>
    )
}
