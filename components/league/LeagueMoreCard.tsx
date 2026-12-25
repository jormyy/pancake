import MaterialIcons from '@/components/ui/MaterialIcons'
import type { ComponentProps } from 'react'
import { Card } from '@/components/ui/Card'
import { SectionBand } from '@/components/ui/SectionBand'
import { colors, controlSize, layout, spacing } from '@/constants/tokens'
import { cx } from '@/lib/cx'
import type { LeagueSection } from '@/lib/league/tabs'
import styles from './LeagueMoreCard.module.css'

type IconName = ComponentProps<typeof MaterialIcons>['name']

const MORE_ITEMS: readonly { key: LeagueSection; label: string; icon: IconName }[] = [
    { key: 'history', label: 'Activity', icon: 'swap-horiz' },
    { key: 'picks', label: 'Picks', icon: 'sports-basketball' },
    { key: 'seasons', label: 'History', icon: 'emoji-events' },
    { key: 'draft', label: 'Draft', icon: 'groups' },
    { key: 'settings', label: 'Settings', icon: 'settings' },
]

/** The Card's React Native style; Card still takes one. */
const CARD = { width: '100%', maxWidth: layout.formMaxWidth + 2 * layout.pagePadX.regular, alignSelf: 'center', overflow: 'hidden', marginTop: spacing.md } as const

export function LeagueMoreCard({ onSelect, activeTab }: {
    onSelect: (tab: LeagueSection) => void
    activeTab?: LeagueSection
}) {
    return (
        <Card padding="none" elevated="none" style={CARD}>
            <SectionBand label="More" />
            {MORE_ITEMS.map((item, index) => {
                const active = item.key === activeTab
                return (
                    <button
                        type="button"
                        key={item.key}
                        onClick={() => onSelect(item.key)}
                        aria-label={item.label}
                        className={cx(styles.row, index < MORE_ITEMS.length - 1 && styles.divider)}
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
