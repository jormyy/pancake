import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import styles from './ModalLayer.module.css'

type ModalLayerProps = {
    visible: boolean
    onRequestClose?: () => void
    children: ReactNode
    'aria-label'?: string
    'aria-labelledby'?: string
}

const focusable = (element: Node) => {
    if (!(element instanceof HTMLElement)) return false
    if (element.hasAttribute('tabindex') && element.tabIndex < 0) return false
    try { element.focus({ preventScroll: true }) } catch { return false }
    return document.activeElement === element
}

function focusFirst(node: Node): boolean {
    for (const child of node.childNodes) if (focusable(child) || focusFirst(child)) return true
    return false
}

function focusLast(node: Node): boolean {
    for (let index = node.childNodes.length - 1; index >= 0; index--) {
        const child = node.childNodes[index]
        if (focusLast(child) || focusable(child)) return true
    }
    return false
}

/**
 * A full-viewport dialog layer in a body portal: Escape requests close, focus stays inside while it is
 * shown, and focus returns to the opener when it closes. It replaces react-native-web's Modal.
 */
export function ModalLayer({ visible, onRequestClose, children, ...label }: ModalLayerProps) {
    if (!visible || typeof document === 'undefined') return null
    return createPortal(<ActiveLayer onRequestClose={onRequestClose} label={label}>{children}</ActiveLayer>, document.body)
}

function ActiveLayer({ onRequestClose, label, children }: { onRequestClose?: () => void; label: Pick<ModalLayerProps, 'aria-label' | 'aria-labelledby'>; children: ReactNode }) {
    const trap = useRef<HTMLDivElement>(null)
    const [opener] = useState(() => document.activeElement)
    const close = useRef(onRequestClose)
    close.current = onRequestClose

    useLayoutEffect(() => {
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key !== 'Escape' || event.repeat || event.defaultPrevented) return
            event.stopPropagation()
            close.current?.()
        }
        document.addEventListener('keydown', onKeyDown)
        return () => document.removeEventListener('keydown', onKeyDown)
    }, [])

    useLayoutEffect(() => {
        let trapping = false
        let lastFocused: Element | null = null
        const keepFocusInside = () => {
            const root = trap.current
            if (!root || trapping) return
            trapping = true
            try {
                if (document.activeElement instanceof Node && !root.contains(document.activeElement)) {
                    let focused = focusFirst(root)
                    if (lastFocused === document.activeElement) focused = focusLast(root)
                    if (!focused) root.focus({ preventScroll: true })
                }
            } finally { trapping = false }
            lastFocused = document.activeElement
        }
        keepFocusInside()
        document.addEventListener('focus', keepFocusInside, true)
        return () => document.removeEventListener('focus', keepFocusInside, true)
    }, [])

    useEffect(() => () => {
        if (opener instanceof HTMLElement && document.contains(opener) && (!document.activeElement || document.activeElement === document.body)) opener.focus()
    }, [opener])

    // Same order as react-native-web: focus brackets around the trap, which holds the fixed dialog.
    return (
        <>
            <div className={styles.bracket} tabIndex={0} role="none" />
            <div ref={trap} className={styles.trap}>
                <div className={styles.layer} role="dialog" aria-modal="true" {...label}>
                    <div className={styles.content}>{children}</div>
                </div>
            </div>
            <div className={styles.bracket} tabIndex={0} role="none" />
        </>
    )
}
