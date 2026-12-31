import { createContext, useCallback, useEffect, useId, useMemo, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import { useWindowDimensions } from '@/lib/window-dimensions'
import MaterialIcons from '@/components/ui/MaterialIcons'
import { useReducedMotion } from '@/components/Motion'
import { breakpoints, colors, controlSize, layout } from '@/constants/tokens'
import { cx } from '@/lib/cx'
import { ModalLayer } from './ModalLayer'
import styles from './feedback.module.css'
import { Button } from './Button'
import { focusableDialogElements, trapDialogTabFocus } from './dialogFocus'
import { scheduleWebFocusRecovery } from './webFocus'

type ToastVariant = 'info' | 'success' | 'warning' | 'error'

type ToastInput = { message: string; title?: string; variant?: ToastVariant; duration?: number }
type Toast = Required<Omit<ToastInput, 'title'>> & { id: number; title?: string; leaving?: boolean }

type ConfirmInput = {
    title: string
    message?: string
    confirmText?: string
    cancelText?: string
    destructive?: boolean
}
type PointerClick = { x: number; y: number; time: number }
type Confirmation = ConfirmInput & {
    id: number
    openingClick?: PointerClick | null
    /** When the question had been on screen and usable for REPEAT_PRESS_MS. Unset until then. */
    readableAt?: number
    resolve: (value: boolean) => void
    result?: boolean
    opener: HTMLElement | null
}

type FeedbackApi = {
    toast: (input: ToastInput) => void
    success: (message: string, title?: string) => void
    clearSuccess: () => void
    error: (message: string, title?: string) => void
    info: (message: string, title?: string) => void
    confirm: (input: ConfirmInput) => Promise<boolean>
}

const FeedbackContext = createContext<FeedbackApi | null>(null)

export const feedbackBridge: { api: FeedbackApi | null } = { api: null }

const VARIANT_META: Record<ToastVariant, { icon: ComponentIcon; color: string; bg: string }> = {
    info: { icon: 'info', color: colors.accent, bg: colors.bgCard },
    success: { icon: 'check-circle', color: colors.success, bg: colors.bgCard },
    warning: { icon: 'warning', color: colors.warning, bg: colors.bgCard },
    error: { icon: 'error', color: colors.danger, bg: colors.bgCard },
}
type ComponentIcon = 'info' | 'check-circle' | 'warning' | 'error'

let toastSeq = 1

const DIALOG_BUTTON = { flex: 1 }
const REPEAT_PRESS_RADIUS_PX = 12
const REPEAT_PRESS_MS = 500
// A longer gap between frames is a stall. A phone that always draws slowly still gets there, only later.
const LONGEST_FRAME_MS = 50
// Animated.timing's lengths for a toast's fade.
const TOAST_LEAVE_MS = 140

function isRepeatPress({ openingClick, readableAt = Infinity }: Confirmation, event: PointerEvent) {
    // Browsers move a touch onto a nearby button before they click it, so a touch's position
    // cannot tell the second half of a double tap from an answer. Nobody reads the question this fast.
    if (event.pointerType === 'touch') return event.timeStamp < readableAt
    return openingClick != null && event.timeStamp - openingClick.time < REPEAT_PRESS_MS
        && Math.hypot(event.clientX - openingClick.x, event.clientY - openingClick.y) <= REPEAT_PRESS_RADIUS_PX
}

/**
 * Reports when the question has been on screen for REPEAT_PRESS_MS. It adds up drawn frames instead of reading the clock:
 * a stalled page shows nothing new, and WebKit dates a touch made during a stall at the stall's end.
 */
function whenReadable(report: (at: number) => void) {
    let shown = 0
    let last: number | undefined
    const count = () => {
        const now = performance.now()
        if (last !== undefined) shown += Math.min(now - last, LONGEST_FRAME_MS)
        last = now
        if (shown >= REPEAT_PRESS_MS) report(now)
        else frame = requestAnimationFrame(count)
    }
    // A frame's callback runs before that frame is drawn, so the question is on screen only from the second one.
    let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(count) })
    return () => cancelAnimationFrame(frame)
}

export function FeedbackProvider({ children }: { children: ReactNode }) {
    const bottomSheet = useWindowDimensions().width < breakpoints.compact
    const [toasts, setToasts] = useState<Toast[]>([])
    const [confirmState, setConfirmState] = useState<Confirmation | null>(null)
    const [confirmVisible, setConfirmVisible] = useState(false)
    const activeConfirm = useRef<Confirmation | null>(null)
    const confirmQueue = useRef<Confirmation[]>([])
    const confirmSequence = useRef(0)
    const lastPointerClick = useRef<PointerClick | null>(null)
    const freshPressFor = useRef<number | null>(null)
    const mounted = useRef(true)
    const timers = useRef<Map<number, ReturnType<typeof setTimeout>>>(new Map())
    const dialogId = useId().replace(/[^a-zA-Z0-9_-]/g, '')
    const dialogContainerId = `${dialogId}-confirm-dialog`
    const dialogTitleId = `${dialogId}-confirm-title`
    const dialogMessageId = `${dialogId}-confirm-message`

    useEffect(() => {
        if (typeof document === 'undefined') return
        // Capture before an opener in another portal unmounts. WebKit can report both taps as click 1.
        const rememberClick = (event: MouseEvent) => {
            lastPointerClick.current = event.detail === 0 ? null : { x: event.clientX, y: event.clientY, time: event.timeStamp }
        }
        document.addEventListener('click', rememberClick, true)
        return () => document.removeEventListener('click', rememberClick, true)
    }, [])

    const dismiss = useCallback((id: number) => {
        setToasts((prev) => prev.map((t) => t.id === id ? { ...t, leaving: true } : t))
        const timer = timers.current.get(id)
        if (timer) {
            clearTimeout(timer)
            timers.current.delete(id)
        }
    }, [])

    const toast = useCallback(
        (input: ToastInput) => {
            const variant = input.variant ?? 'info'
            const duration = input.duration ?? (variant === 'error' ? 6000 : 4200)
            const id = toastSeq++
            setToasts((prev) => [...prev.slice(-2), { id, message: input.message, title: input.title, variant, duration }])
            timers.current.set(id, setTimeout(() => dismiss(id), duration))
        },
        [dismiss],
    )

    const advanceConfirm = useCallback(() => {
        if (!mounted.current || activeConfirm.current) return
        const next = confirmQueue.current.shift()
        if (!next) return
        // For a queued question the previous answer is the opener. A held finger's later release isn't.
        next.openingClick = lastPointerClick.current
        activeConfirm.current = next
        setConfirmState(next)
        setConfirmVisible(true)
    }, [])

    const confirm = useCallback(
        (input: ConfirmInput) =>
            new Promise<boolean>((resolve) => {
                if (!mounted.current) { resolve(false); return }
                const opener = typeof document !== 'undefined'
                    && document.activeElement instanceof HTMLElement ? document.activeElement : null
                confirmQueue.current.push({ ...input, resolve, opener, id: ++confirmSequence.current })
                advanceConfirm()
            }),
        [advanceConfirm],
    )

    useEffect(() => {
        if (confirmState || activeConfirm.current?.result === undefined) return
        const completed = activeConfirm.current
        activeConfirm.current = null
        if (completed.opener?.isConnected) completed.opener.focus()
        completed.resolve(completed.result!)
        queueMicrotask(advanceConfirm)
    }, [confirmState, advanceConfirm])

    useEffect(() => {
        mounted.current = true
        const toastTimers = timers.current
        const queued = confirmQueue.current
        return () => {
            mounted.current = false
            activeConfirm.current?.resolve(false)
            activeConfirm.current = null
            queued.splice(0).forEach(request => request.resolve(false))
            toastTimers.forEach(timer => clearTimeout(timer))
            toastTimers.clear()
        }
    }, [])

    const api = useMemo<FeedbackApi>(
        () => ({
            toast,
            success: (message, title) => toast({ message, title, variant: 'success' }),
            clearSuccess: () => setToasts(current => current.filter(item => item.variant !== 'success')),
            error: (message, title) => toast({ message, title, variant: 'error' }),
            info: (message, title) => toast({ message, title, variant: 'info' }),
            confirm,
        }),
        [toast, confirm],
    )

    useEffect(() => {
        feedbackBridge.api = api
        return () => {
            if (feedbackBridge.api === api) feedbackBridge.api = null
        }
    }, [api])

    useEffect(() => {
        if (!confirmState || !confirmVisible || typeof document === 'undefined') return
        const focusDialog = () => {
            const dialog = document.getElementById(dialogContainerId)
            if (!(dialog instanceof HTMLElement)) return

            if (dialog.contains(document.activeElement)) return

            const firstAction = focusableDialogElements(dialog)[0]
            if (firstAction) firstAction.focus()
            else dialog.focus()
        }
        return scheduleWebFocusRecovery(focusDialog)
    }, [confirmState, confirmVisible, dialogContainerId])

    useEffect(() => {
        const question = activeConfirm.current
        if (confirmState && question) return whenReadable(at => { question.readableAt = at })
    }, [confirmState])

    const closeConfirm = (result: boolean) => {
        const current = activeConfirm.current
        if (!current || current.result !== undefined) return
        // A long press can release over a new dialog without a press there. Keyboard clicks have no pointer.
        if (result && current.destructive && lastPointerClick.current && freshPressFor.current !== current.id) return
        current.result = result
        setConfirmVisible(false)
        setConfirmState(null)
    }

    return (
        <FeedbackContext.Provider value={api}>
            {children}
            <div className={styles.toastHost}>
                {toasts.map((t) => {
                    const meta = VARIANT_META[t.variant]
                    return (
                        <ToastView key={t.id} toast={t} onExited={() => setToasts(prev => prev.filter(item => item.id !== t.id))}>
                            <MaterialIcons name={meta.icon} size={controlSize.icon.md} color={meta.color} />
                            <div className={styles.toastBody}>
                                {t.title ? <span className={styles.toastTitle}>{t.title}</span> : null}
                                <span className={styles.toastMessage}>{t.message}</span>
                            </div>
                            <button type="button" onClick={() => dismiss(t.id)} className={styles.toastDismiss} aria-label="Dismiss">
                                <MaterialIcons name="close" size={layout.feedback.dismissIconSize} color={colors.textMuted} />
                            </button>
                        </ToastView>
                    )
                })}
            </div>

            {confirmState ? <ModalLayer visible={confirmVisible} onRequestClose={() => closeConfirm(false)}>
                <div className={bottomSheet ? styles.dialogScrimBottom : styles.dialogScrim} onClick={() => closeConfirm(false)}>
                    <div
                        id={dialogContainerId}
                        className={bottomSheet ? styles.dialogBottom : styles.dialog}
                        onClick={event => event.stopPropagation()}
                        role="dialog"
                        aria-modal
                        aria-labelledby={dialogTitleId}
                        aria-describedby={confirmState.message ? dialogMessageId : undefined}
                        tabIndex={-1}
                        onKeyDown={event => trapDialogTabFocus(dialogContainerId, event)}
                    >
                        {bottomSheet ? <div className={styles.grabber} aria-hidden /> : null}
                        <span id={dialogTitleId} className={styles.dialogTitle}>{confirmState.title}</span>
                        {confirmState.message ? (
                            <span id={dialogMessageId} className={styles.dialogMessage}>{confirmState.message}</span>
                        ) : null}
                        <div className={styles.dialogActions}
                            onPointerDownCapture={event => {
                                freshPressFor.current = isRepeatPress(confirmState, event) ? null : confirmState.id
                            }}
                            onPointerCancelCapture={() => { freshPressFor.current = null }}
                        >
                            <Button
                                title={confirmState.cancelText ?? 'Cancel'}
                                variant="secondary"
                                onClick={() => closeConfirm(false)}
                                style={DIALOG_BUTTON}
                            />
                            <Button
                                title={confirmState.confirmText ?? 'Confirm'}
                                variant={confirmState.destructive ? 'danger' : 'primary'}
                                onClick={() => closeConfirm(true)}
                                style={DIALOG_BUTTON}
                            />
                        </div>
                    </div>
                </div>
            </ModalLayer> : null}
        </FeedbackContext.Provider>
    )
}

function ToastView({ toast, onExited, children }: { toast: Toast; onExited: () => void; children: ReactNode }) {
    const reduced = useReducedMotion()
    const finish = useRef(onExited)
    finish.current = onExited
    useEffect(() => {
        if (!toast.leaving) return
        // A timer ends the fade, so a toast also leaves where animation events never fire.
        const timer = setTimeout(() => finish.current(), reduced ? 0 : TOAST_LEAVE_MS)
        return () => clearTimeout(timer)
    }, [reduced, toast.leaving])
    return (
        <div className={cx(styles.toast, !reduced && (toast.leaving ? styles.toastLeaving : styles.toastEntering), reduced && toast.leaving && styles.toastGone)}
            style={{ borderLeftColor: VARIANT_META[toast.variant].color }}>
            {children}
        </div>
    )
}
