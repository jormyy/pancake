import MaterialIcons from '@/components/ui/MaterialIcons'
import { ReactNode, useEffect, useId, useRef } from 'react'
import { useWindowDimensions } from '@/lib/window-dimensions'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { breakpoints, colors, controlSize, spacing } from '@/constants/tokens'
import { cx } from '@/lib/cx'
import { trapDialogTabFocus } from './dialogFocus'
import { ModalLayer } from './ModalLayer'
import { keepScrollOnFocusReturn, scheduleWebFocusRecovery } from './webFocus'
import styles from './Sheet.module.css'

export function Sheet({
    visible,
    suspended = false,
    title,
    accessibilityLabel,
    onClose,
    children,
}: {
    visible: boolean
    suspended?: boolean
    title?: string
    accessibilityLabel?: string
    onClose: () => void
    children: ReactNode
}) {
    const { width } = useWindowDimensions()
    const insets = useSafeAreaInsets()
    const bottomSheet = width < breakpoints.compact
    const id = useId().replace(/[^a-zA-Z0-9_-]/g, '')
    const dialogId = `sheet-${id}`
    const titleId = `sheet-title-${id}`
    const shown = visible && !suspended
    const scrollRef = useRef<HTMLDivElement>(null)
    const scrollY = useRef(0)
    const restoreY = useRef<number | null>(null)

    useEffect(() => {
        if (!visible) {
            scrollY.current = 0
            restoreY.current = null
        } else if (suspended) restoreY.current = scrollY.current
    }, [visible, suspended])

    useEffect(() => {
        if (!shown) return
        return scheduleWebFocusRecovery(() => {
            const dialog = document.getElementById(dialogId)
            if (dialog instanceof HTMLElement && !dialog.contains(document.activeElement)) dialog.focus()
        })
    }, [shown, dialogId])

    useEffect(() => {
        if (!visible) return
        const opener = document.activeElement
        return () => { if (opener instanceof HTMLElement && opener !== document.body) keepScrollOnFocusReturn(opener) }
    }, [visible])

    // Restore the scroll position a suspended sheet had once its content lays out again.
    useEffect(() => {
        const body = scrollRef.current
        const y = restoreY.current
        if (!shown || !body || y == null) return
        restoreY.current = null
        body.scrollTop = y
    }, [shown])

    return (
        <ModalLayer visible={shown} onRequestClose={onClose} {...(title ? { 'aria-labelledby': titleId } : { 'aria-label': accessibilityLabel })}>
            <div className={cx(styles.scrim, bottomSheet ? styles.scrimBottom : styles.scrimCenter)}>
                <button type="button" className={styles.backdrop} onClick={onClose} aria-label="Close" />
                <div
                    id={dialogId}
                    tabIndex={-1}
                    className={cx(styles.panel, bottomSheet ? styles.panelBottom : styles.panelCenter)}
                    style={bottomSheet ? { paddingBottom: Math.max(insets.bottom, spacing.lg) } : undefined}
                    onKeyDown={event => trapDialogTabFocus(dialogId, event)}
                >
                    {bottomSheet ? <div className={styles.grabber} aria-hidden /> : null}
                    {title || !bottomSheet ? (
                        <div className={styles.header}>
                            <span id={titleId} className={styles.title}>{title}</span>
                            <button type="button" className={styles.close} onClick={onClose} aria-label="Close">
                                <MaterialIcons name="close" size={controlSize.icon.md} color={colors.textSecondary} />
                            </button>
                        </div>
                    ) : null}
                    <div
                        ref={scrollRef}
                        className={styles.body}
                        onScroll={event => { if (restoreY.current == null) scrollY.current = event.currentTarget.scrollTop }}
                    >
                        <div className={styles.bodyContent}>{children}</div>
                    </div>
                </div>
            </div>
        </ModalLayer>
    )
}
