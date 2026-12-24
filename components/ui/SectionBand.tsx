import type { ReactNode } from 'react'
import { colors as palette, componentTokens } from '@/constants/tokens'
import { cx } from '@/lib/cx'
import { domStyle } from '@/lib/dom-style'
import styles from './SectionBand.module.css'

type NativeStyle = Parameters<typeof domStyle>[0]

type Props = {
    label: string
    detail?: ReactNode
    tone?: keyof typeof componentTokens.sectionBand.tones
    variant?: 'standard' | 'matchup' | 'action' | 'plain'
    /** React Native styles from callers that have not converted yet. */
    labelStyle?: NativeStyle
    style?: NativeStyle
    decorative?: boolean
    testID?: string
}

export function SectionBand({ label, detail, tone = 'default', variant = 'standard', labelStyle, decorative = false, style, testID }: Props) {
    const colors = componentTokens.sectionBand.tones[tone]
    const semantics = decorative
        ? { role: 'presentation' as const, 'aria-hidden': true }
        : { role: 'heading' as const, 'aria-level': 2, 'aria-label': label }
    return <div {...semantics} data-testid={testID}
        className={cx(styles.band, (variant === 'matchup' || variant === 'action') && styles.matchup, variant === 'action' && styles.action, variant === 'plain' && styles.plain)}
        style={{ backgroundColor: variant === 'plain' ? palette.transparent : colors.backgroundColor, ...domStyle(style) }}>
        <span className={styles.label} style={{ color: colors.color, ...domStyle(labelStyle) }}>{label}</span>
        {detail != null ? <div className={styles.detail}>{detail}</div> : null}
    </div>
}
