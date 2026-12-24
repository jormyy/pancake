import { memo } from 'react'
import { cx } from '@/lib/cx'
import styles from './InjuryTag.module.css'

export function injuryTagKind(status: string | null | undefined): 'out' | 'ir' | 'dtd' | null {
    if (!status) return null
    const value = status.trim().toLowerCase()
    if (value === 'out') return 'out'
    if (value === 'ir') return 'ir'
    if (value === 'day-to-day' || value === 'gtd' || value === 'dtd') return 'dtd'
    return null
}

const LARGE_AVATAR = 48

const TAGS = {
    out: { text: 'OUT', label: 'Out', tone: styles.out },
    ir: { text: 'IR', label: 'Injured reserve', tone: styles.out },
    dtd: { text: 'DTD', label: 'Day-To-Day', tone: styles.dtd },
} as const

export const InjuryTag = memo(function InjuryTag({ status, avatarSize }: { status: string | null | undefined; avatarSize: number }) {
    const kind = injuryTagKind(status)
    if (!kind) return null
    const tag = TAGS[kind]
    return (
        <div className={styles.anchor}>
            <span data-testid="injury-tag" aria-label={tag.label} className={cx(styles.tag, avatarSize >= LARGE_AVATAR && styles.large, tag.tone)}>
                {tag.text}
            </span>
        </div>
    )
})
