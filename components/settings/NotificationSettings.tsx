import { useState } from 'react'
import MaterialIcons from '@/components/ui/MaterialIcons'
import { colors } from '@/constants/tokens'
import { cx } from '@/lib/cx'
import {
    eventEnabled,
    setNotificationCategory,
    notificationCategories,
    notificationEvents,
    type NotificationCategory,
    type NotificationPreferences,
} from '@/lib/notification-preferences'
import { SettingsGroup, SettingsRow, SettingsToggle } from './SettingsGroup'
import styles from './NotificationSettings.module.css'

const legacyKeys = { trade: 'tradeEnabled', waiver: 'waiverEnabled', draft: 'draftEnabled' } as const

export function NotificationSettings({ preferences, disabled, onChange }: {
    preferences: NotificationPreferences
    disabled: boolean
    onChange: (update: (current: NotificationPreferences) => NotificationPreferences) => void
}) {
    const [expanded, setExpanded] = useState<Partial<Record<NotificationCategory, boolean>>>({ trade: true, draft: true, waiver: true })
    const master = preferences.masterEnabled !== false
    function categoryEnabled(category: NotificationCategory, current = preferences) {
        const legacy = category in legacyKeys ? current[legacyKeys[category as keyof typeof legacyKeys]] : current.activityEnabled
        return legacy && current.categories?.[category] !== false
    }
    function toggleCategory(category: NotificationCategory) {
        onChange(current => setNotificationCategory(current, category, !categoryEnabled(category, current)))
    }
    const anyExpanded = Object.values(expanded).some(Boolean)
    // Native buttons toggle once on Space or Enter, so the switches need no key handling of their own.
    return (
        <div className={styles.content}>
            <SettingsGroup>
                <SettingsRow label="All notifications" role="switch" checked={master} disabled={disabled}
                    onPress={() => onChange(current => ({ ...current, masterEnabled: current.masterEnabled === false }))}
                    accessory={<SettingsToggle on={master} />} />
                <SettingsRow label={anyExpanded ? 'Collapse all' : 'Expand all'} disabled={disabled}
                    onPress={() => setExpanded(Object.fromEntries(Object.keys(notificationCategories).map(key => [key, !anyExpanded])))} />
            </SettingsGroup>
            {(Object.keys(notificationCategories) as NotificationCategory[]).map(category => (
                <div key={category} className={styles.card}>
                    <div className={styles.header}>
                        <button type="button" className={styles.heading} aria-expanded={!!expanded[category]}
                            aria-label={`${notificationCategories[category]} events`}
                            onClick={() => setExpanded(current => ({ ...current, [category]: !current[category] }))}>
                            <span className={styles.title}>{notificationCategories[category]}</span>
                            <MaterialIcons name={expanded[category] ? 'expand-less' : 'expand-more'} size={22} color={colors.textMuted} />
                        </button>
                        <button type="button" className={styles.categorySwitch} role="switch" aria-checked={categoryEnabled(category)}
                            aria-label={`All ${notificationCategories[category].toLowerCase()} notifications`}
                            disabled={disabled || !master} onClick={() => toggleCategory(category)}>
                            <SettingsToggle on={categoryEnabled(category)} />
                        </button>
                    </div>
                    {expanded[category] ? notificationEvents.filter(event => event.category === category && event.key !== 'watched_player_dropped').map(event => (
                        <button type="button" key={event.key} className={cx(styles.event, (!master || !categoryEnabled(category)) && styles.dimmed)}
                            role="switch" aria-checked={eventEnabled(preferences, event.key)}
                            aria-label={`${notificationCategories[category]}: ${event.label}`}
                            disabled={disabled || !master || !categoryEnabled(category)}
                            onClick={() => onChange(current => ({ ...current, events: { ...current.events, [event.key]: !eventEnabled(current, event.key) } }))}>
                            <span className={styles.label}>{event.label}</span>
                            <SettingsToggle on={eventEnabled(preferences, event.key)} />
                        </button>
                    )) : null}
                </div>
            ))}
        </div>
    )
}
