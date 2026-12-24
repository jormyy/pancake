import { ComponentProps } from 'react'
import MaterialIcons from '@/components/ui/MaterialIcons'
import { colors, controlSize, spacing } from '@/constants/tokens'
import { Button } from '@/components/ui'
import { PromptFrame } from '@/components/ui/PromptFrame'
import { cx } from '@/lib/cx'
import styles from './EmptyState.module.css'

type IconName = ComponentProps<typeof MaterialIcons>['name']

type Props = {
    message: string
    description?: string
    icon?: IconName
    actionLabel?: string
    onAction?: () => void
    fullScreen?: boolean
    framed?: boolean
    reserveCopy?: { message: string; description: string }
}

export function StatusEmptyState({ loading = false, message, description, accessibilityLabel, nativeID }: {
    loading?: boolean
    message: string
    description: string
    accessibilityLabel: string
    nativeID?: string
}) {
    return (
        <div id={nativeID} className={styles.status} role="status" aria-live="polite" aria-busy={loading ? true : undefined} aria-label={accessibilityLabel}>
            <div className={styles.statusSlot}>{!loading ? <EmptyState message={message} description={description} fullScreen={false} /> : null}</div>
        </div>
    )
}

export function EmptyState({ message, description, icon, actionLabel, onAction, fullScreen = true, framed, reserveCopy }: Props) {
    if (!fullScreen) {
        return (
            <div className={styles.inline}>
                <span className={styles.inlineText}>{message}</span>
                {description ? <span className={styles.description}>{description}</span> : null}
                {actionLabel && onAction ? <Button title={actionLabel} variant="outline" size="sm" onPress={onAction} /> : null}
            </div>
        )
    }

    return (
        <PromptFrame fullScreen={fullScreen} framed={framed}>
            {icon ? (
                <div className={styles.iconCircle}>
                    <MaterialIcons name={icon} size={controlSize.icon.lg} color={colors.primary} />
                </div>
            ) : null}
            {reserveCopy ? (
                <div className={styles.reserved}>
                    <span className={cx(styles.title, styles.measure)} aria-hidden>{reserveCopy.message}</span>
                    <span className={cx(styles.title, styles.overlay)}>{message}</span>
                </div>
            ) : <span className={styles.title}>{message}</span>}
            {description ? reserveCopy ? (
                <div className={styles.reservedDescription}>
                    <span className={cx(styles.description, styles.measure)} aria-hidden>{reserveCopy.description}</span>
                    <span className={cx(styles.description, styles.overlay)}>{description}</span>
                </div>
            ) : <span className={styles.description}>{description}</span> : null}
            {actionLabel && onAction ? (
                <Button title={actionLabel} variant="outline" onPress={onAction} style={{ marginTop: spacing.sm }} />
            ) : null}
        </PromptFrame>
    )
}

