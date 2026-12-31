import type { ReactNode, CSSProperties } from 'react'
import { colors as palette, componentTokens } from '@/constants/tokens'
import { cx } from '@/lib/cx'
import styles from './SectionBand.module.css'


type Props = {
    label: string
    'aria-label'?: string
    detail?: ReactNode
    tone?: keyof typeof componentTokens.sectionBand.tones
    variant?: 'standard' | 'matchup' | 'action' | 'plain'
    labelStyle?: CSSProperties
    style?: CSSProperties
    decorative?: boolean
    'data-testid'?: string
}

export function SectionBand({ label, 'aria-label': ariaLabel, detail, tone = 'default', variant = 'standard', labelStyle, decorative = false, style, 'data-testid': testId }: Props) {
    const colors = componentTokens.sectionBand.tones[tone]
    const semantics = decorative
        ? { role: 'presentation' as const }
        : { role: 'heading' as const, 'aria-level': 2, 'aria-label': ariaLabel ?? label }
    return <div {...semantics} data-testid={testId}
        className={cx(styles.band, (variant === 'matchup' || variant === 'action') && styles.matchup, variant === 'action' && styles.action, variant === 'plain' && styles.plain)}
        style={{ backgroundColor: variant === 'plain' ? palette.transparent : colors.backgroundColor, ...style }}>
        <span aria-hidden={decorative || undefined} className={styles.label} style={{ color: colors.color, ...labelStyle }}>{label}</span>
        {detail != null ? <div className={styles.detail}>{detail}</div> : null}
    </div>
}
