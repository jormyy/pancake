import MaterialIcons from '@/components/ui/MaterialIcons'
import { useRef, type ReactNode } from 'react'
import { Pressable, StyleSheet, View } from 'react-native'
import type { MotionPressable } from '@/components/Motion'
import { cx } from '@/lib/cx'
import { domStyle } from '@/lib/dom-style'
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
    return <button type="button" className={noticeStyles.icon}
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

type AccessibilityState = { selected?: boolean; disabled?: boolean; checked?: boolean; expanded?: boolean; busy?: boolean }

type AssetSelectionRowProps = {
    locks: readonly AssetLock[]
    label: string
    children: ReactNode
    onPress?: () => void
    disabled?: boolean
    /** MotionPressable rows dim when disabled; a plain row keeps its look, as the Pressable it replaces did. */
    component?: typeof MotionPressable
    disabledOpacity?: number
    className?: string
    /** A React Native style from a caller that has not converted yet. */
    style?: Parameters<typeof domStyle>[0]
    accessibilityRole?: string
    accessibilityHint?: string
    accessibilityState?: AccessibilityState
    'aria-pressed'?: boolean
    testID?: string
    id?: string
    nativeID?: string
}

/** A pressable asset row. A locked, disabled row keeps its lock icon pressable above an inert, labelled target. */
export function AssetSelectionRow({ locks, label, children, onPress, disabled, component, disabledOpacity, className, style, accessibilityHint,
    accessibilityState, 'aria-pressed': ariaPressed, testID, id, nativeID }: AssetSelectionRowProps) {
    const elementId = id ?? nativeID
    const a11y = {
        'aria-label': label,
        'aria-description': accessibilityHint,
        'aria-selected': accessibilityState?.selected,
        'aria-disabled': accessibilityState?.disabled ?? disabled,
        'aria-pressed': ariaPressed,
    }
    if (!disabled || !locks.length) {
        if (component) {
            const Row = component
            return <Row className={className} style={style} onPress={onPress} disabled={disabled} disabledOpacity={disabledOpacity}
                accessibilityLabel={label} accessibilityHint={accessibilityHint} accessibilityState={accessibilityState} testID={testID} id={elementId}>{children}</Row>
        }
        return <button type="button" {...a11y} className={cx(noticeStyles.row, className)} style={domStyle(style)} onClick={onPress} disabled={disabled}
            data-testid={testID} id={elementId}>{children}</button>
    }
    return <div className={cx(noticeStyles.lockedRow, className)} style={{ ...domStyle(style), ...component ? { opacity: disabledOpacity ?? 0.58 } : null }}>
        <button type="button" {...a11y} className={noticeStyles.target} disabled data-testid={testID} id={elementId} />
        {children}
    </div>
}

export function LockedActionExplanation({ locks, label, children, busy = false }: {
    locks: readonly AssetLock[]; label: string; children: ReactNode; busy?: boolean
}) {
    const reason = assetLockReason(locks)
    return <View>
        {children}
        {reason && !busy ? <Pressable style={StyleSheet.absoluteFillObject}
            accessibilityRole="button" accessibilityLabel={`Explain unavailable ${label}`} accessibilityHint={reason}
            onPress={() => explainLock(reason)}
            onLongPress={() => explainLock(reason)} /> : null}
    </View>
}
