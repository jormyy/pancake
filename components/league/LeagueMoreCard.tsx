import MaterialIcons from '@/components/ui/MaterialIcons'
import type { ComponentProps } from 'react'
import { Card } from '@/components/ui/Card'
import { SectionBand } from '@/components/ui/SectionBand'
import { colors, controlSize, layout, spacing } from '@/constants/tokens'
import { cx } from '@/lib/cx'
import type { LeagueSection } from '@/lib/league/tabs'
import styles from './LeagueMoreCard.module.css'

type IconName = ComponentProps<typeof MaterialIcons>['name']

const TOOLS = {
    picks: { label: 'Picks', icon: 'sports-basketball' },
    draft: { label: 'Draft', icon: 'groups' },
    seasons: { label: 'History', icon: 'emoji-events' },
    history: { label: 'Activity', icon: 'swap-horiz' },
    settings: { label: 'Settings', icon: 'settings' },
} as const satisfies Partial<Record<LeagueSection, { label: string; icon: IconName }>>

const PHONE_ORDER = ['picks', 'draft', 'seasons', 'history', 'settings'] as const
const MORE_ORDER = ['history', 'picks', 'seasons', 'draft', 'settings'] as const

const CARD = { width: '100%', maxWidth: layout.formMaxWidth + 2 * layout.pagePadX.regular, alignSelf: 'center', overflow: 'hidden', marginTop: spacing.md } as const

export function LeagueMoreCard({ onSelect, activeTab, phone }: {
    onSelect: (tab: LeagueSection) => void
    activeTab?: LeagueSection
    phone?: boolean
}) {
    if (phone) {
        return (
            <div className={styles.toolBand}>
                <div className={styles.tools} role="group" aria-label="League tools">
                    {PHONE_ORDER.map(key => (
                        <button key={key} id={`league-tool-${key}`} type="button" className={styles.tool} onClick={() => onSelect(key)}>
                            {TOOLS[key].label}
                        </button>
                    ))}
                </div>
            </div>
        )
    }

    return (
        <Card padding="none" elevated="none" style={CARD}>
            <SectionBand label="More" />
            {MORE_ORDER.map((key, index) => {
                const item = TOOLS[key]
                const active = key === activeTab
                return (
                    <button
                        type="button"
                        key={key}
                        onClick={() => onSelect(key)}
                        aria-label={item.label}
                        className={cx(styles.row, index < MORE_ORDER.length - 1 && styles.divider)}
                    >
                        <MaterialIcons name={item.icon} size={controlSize.icon.md} color={active ? colors.primaryDark : colors.textSecondary} />
                        <span className={cx(styles.label, active && styles.labelActive)}>{item.label}</span>
                        <MaterialIcons name="chevron-right" size={controlSize.icon.md} color={colors.textMuted} />
                    </button>
                )
            })}
        </Card>
    )
}
