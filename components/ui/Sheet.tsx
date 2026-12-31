import MaterialIcons from '@/components/ui/MaterialIcons'
import { ReactNode, useEffect, useId, useLayoutEffect, useRef, type RefObject } from 'react'
import { useWindowDimensions } from '@/lib/window-dimensions'
import { breakpoints, colors, controlSize, spacing } from '@/constants/tokens'
import { cx } from '@/lib/cx'
import { trapDialogTabFocus } from './dialogFocus'
import { ModalLayer } from './ModalLayer'
import { keepScrollOnFocusReturn, scheduleWebFocusRecovery } from './webFocus'
import styles from './Sheet.module.css'

export function Sheet({
    visible,
    suspended = false,
    scrollPosition,
    title,
    'aria-label': ariaLabel,
    onClose,
    children,
}: {
    visible: boolean
    suspended?: boolean
    scrollPosition?: RefObject<number>
    title?: string
    'aria-label'?: string
    onClose: () => void
    children: ReactNode
}) {
    const { width } = useWindowDimensions()
    const bottomSheet = width < breakpoints.compact
    const id = useId().replace(/[^a-zA-Z0-9_-]/g, '')
    const dialogId = `sheet-${id}`
    const titleId = `sheet-title-${id}`
    const shown = visible && !suspended
    const scrimRef = useRef<HTMLDivElement>(null)
    const scrollRef = useRef<HTMLDivElement>(null)
    const scrollY = useRef(0)
    const restoreY = useRef<number | null>(scrollPosition?.current ?? null)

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
    useLayoutEffect(() => {
        const body = scrollRef.current
        const y = restoreY.current
        if (!shown || !body || y == null) return
        restoreY.current = null
        body.scrollTop = y
    }, [shown])

    useLayoutEffect(() => {
        const scrim = scrimRef.current
        const body = scrollRef.current
        if (!shown || !bottomSheet || !scrim || !body) return
        const viewport = window.visualViewport
        if (!viewport) return

        const clear = () => {
            scrim.style.removeProperty('--sheet-covered-top')
            scrim.style.removeProperty('--sheet-covered-bottom')
        }
        const fit = () => {
            // The keyboard can pan the visible area without resizing the fixed layer. Don't follow pinch zoom.
            const { height, offsetTop, scale } = viewport
            const covered = scrim.clientHeight - height
            if (scale !== 1 || height <= 0 || covered <= 0) return clear()
            const top = Math.min(covered, Math.max(0, offsetTop))
            scrim.style.setProperty('--sheet-covered-top', `${top}px`)
            scrim.style.setProperty('--sheet-covered-bottom', `${covered - top}px`)

            // The field may have received focus before the body shrank. Avoid scrolling the page or a parent dialog.
            const field = document.activeElement
            if (!field?.matches('input, textarea, [contenteditable]') || !body.contains(field)) return
            const bounds = body.getBoundingClientRect()
            const input = field.getBoundingClientRect()
            if (input.bottom > bounds.bottom) body.scrollTop += input.bottom - bounds.bottom + spacing.sm
            else if (input.top < bounds.top) body.scrollTop -= bounds.top - input.top + spacing.sm
        }
        fit()
        viewport.addEventListener('resize', fit)
        viewport.addEventListener('scroll', fit)
        return () => {
            viewport.removeEventListener('resize', fit)
            viewport.removeEventListener('scroll', fit)
            clear()
        }
    }, [shown, bottomSheet])

    return (
        <ModalLayer visible={shown} onRequestClose={onClose} {...(title ? { 'aria-labelledby': titleId } : { 'aria-label': ariaLabel })}>
            <div ref={scrimRef} className={cx(styles.scrim, bottomSheet ? styles.scrimBottom : styles.scrimCenter)}>
                <button type="button" className={styles.backdrop} onClick={onClose} aria-label="Close" />
                <div
                    id={dialogId}
                    tabIndex={-1}
                    className={cx(styles.panel, bottomSheet ? styles.panelBottom : styles.panelCenter)}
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
                        onScroll={event => {
                            if (restoreY.current != null) return
                            scrollY.current = event.currentTarget.scrollTop
                            if (scrollPosition) scrollPosition.current = scrollY.current
                        }}
                    >
                        <div className={styles.bodyContent}>{children}</div>
                    </div>
                </div>
            </div>
        </ModalLayer>
    )
}
