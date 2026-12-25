import MaterialIcons from '@/components/ui/MaterialIcons'
import { useRef, type ElementType, type ReactNode } from 'react'
import { Pressable, StyleSheet, View, type PressableProps, type StyleProp, type ViewStyle } from 'react-native'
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

export function AssetSelectionRow({ locks, children, style, component: Row = Pressable, disabledOpacity, label, ...props }: Omit<PressableProps, 'style' | 'children' | 'accessibilityLabel'> & {
    locks: readonly AssetLock[]; label: string; children: ReactNode; style?: StyleProp<ViewStyle>; component?: ElementType; disabledOpacity?: number
}) {
    if (!props.disabled || !locks.length) return <Row {...props} accessibilityLabel={label} style={style}
        {...(Row === Pressable ? {} : { disabledOpacity })}>{children}</Row>
    return <View style={[style, Row !== Pressable && { opacity: disabledOpacity ?? 0.58 }]}>
        <Pressable {...props} accessibilityLabel={label} style={StyleSheet.absoluteFillObject} />
        {children}
    </View>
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
