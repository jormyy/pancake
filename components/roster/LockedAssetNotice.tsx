import MaterialIcons from '@/components/ui/MaterialIcons'
import { useRef, type ReactNode, type CSSProperties } from 'react'
import type { PressButton } from '@/components/Motion'
import { cx } from '@/lib/cx'
import { colors, controlSize } from '@/constants/tokens'
import { assetLockReason, type AssetLock } from '@/lib/locked-assets'
import noticeStyles from './LockedAssetNotice.module.css'

async function explainLock(reason: string) {
    const { showAlert } = await import('@/lib/alert')
    showAlert('', reason, 'info')
}

const LONG_PRESS_MS = 500

/** A lock icon inside a pressable row: pressing or holding it explains the lock and never presses the row. */
export function LockedAssetNotice({ locks }: { locks: readonly AssetLock[] }) {
    const reason = assetLockReason(locks)
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
    const held = useRef(false)
    if (!reason) return null
    const cancel = () => { if (timer.current) clearTimeout(timer.current); timer.current = null }
    return <button type="button" className={noticeStyles.icon} data-asset-lock
        aria-label={reason} aria-disabled={false}
        onPointerDown={event => {
            event.stopPropagation()
            held.current = false
            cancel()
            timer.current = setTimeout(() => { held.current = true; void explainLock(reason) }, LONG_PRESS_MS)
        }}
        onPointerUp={cancel} onPointerLeave={cancel} onPointerCancel={cancel}
        onClick={event => {
            event.stopPropagation()
            if (held.current) { held.current = false; return }
            void explainLock(reason)
        }}>
        <MaterialIcons name="lock" size={controlSize.icon.sm} color={colors.textMuted} aria-hidden />
    </button>
}

type AssetSelectionRowProps = {
    locks: readonly AssetLock[]
    label: string
    children: ReactNode
    onClick?: () => void
    onLongPress?: () => void
    disabled?: boolean
    /** PressButton rows dim when disabled; a plain row keeps its look. */
    component?: typeof PressButton
    disabledOpacity?: number
    className?: string
    style?: CSSProperties
    'aria-description'?: string
    'aria-disabled'?: boolean
    'aria-selected'?: boolean
    'aria-pressed'?: boolean
    'data-testid'?: string
    id?: string
}

/** A reservation can block a drop or a trade but still allow profile navigation. */
export function AssetSelectionRow({ locks, label, children, onClick, onLongPress, disabled, component: Row,
    disabledOpacity, className, style, ...attributes }: AssetSelectionRowProps) {
    const target = {
        ...attributes,
        'aria-label': label,
        'aria-disabled': attributes['aria-disabled'] ?? disabled,
        onClick,
        disabled,
    }
    if (!locks.length) {
        return Row ? <Row {...target} className={className} style={style} disabledOpacity={disabledOpacity}
            onLongPress={onLongPress}>{children}</Row>
            : <button type="button" {...target} className={cx(noticeStyles.row, className)} style={style}>{children}</button>
    }
    // The labelled target and the content containing the lock must never be nested buttons.
    return <div className={cx(noticeStyles.selection, className)} style={Row && disabled ? { ...style, opacity: disabledOpacity ?? 0.58 } : style}>
        <button type="button" {...target} className={noticeStyles.target} />
        {children}
    </div>
}

export function LockedActionExplanation({ locks, label, children, busy = false }: {
    locks: readonly AssetLock[]; label: string; children: ReactNode; busy?: boolean
}) {
    const reason = assetLockReason(locks)
    // Pressing or holding the cover explains the lock; a hold ends in the same click.
    return <div className={noticeStyles.lockedRow}>
        {children}
        {reason && !busy ? <button type="button" className={noticeStyles.target}
            aria-label={`Explain unavailable ${label}`} aria-description={reason}
            onClick={() => explainLock(reason)} /> : null}
    </div>
}
