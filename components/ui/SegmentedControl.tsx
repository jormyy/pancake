import { Badge } from '@/components/ui/Badge'
import { useCallback, useEffect, useId, useLayoutEffect, useRef, type KeyboardEvent } from 'react'
import { colors, spacing } from '@/constants/tokens'
import { useScrollEdges } from '@/components/ui/useScrollEdges'
import { cx } from '@/lib/cx'
import { nextRovingIndex } from '@/components/ui/rovingFocus'
import { scheduleWebFocusRecovery, shouldRecoverFocus } from '@/components/ui/webFocus'
import styles from './SegmentedControl.module.css'

export type SegmentOption<T extends string> = {
    label: string
    value: T
    badge?: number
    reserveBadge?: boolean
    'aria-label'?: string
}

type Props<T extends string> = {
    options: SegmentOption<T>[]
    value: T
    onChange: (value: T) => void
    'aria-label'?: string
    idBase?: string
    controlledPanelId?: string
    equalWidth?: boolean
    scrollable?: boolean
    /** Keep every segment on one row instead of wrapping. */
    noWrap?: boolean

    variant?: 'pills' | 'tabs'
}

function focusSegment(idBase: string, value: string, shouldFocus: () => boolean): () => void {
    if (typeof document === 'undefined') return () => {}
    const focus = () => {
        if (!shouldFocus()) return
        const target = document.getElementById(`${idBase}-${value}`)
        if (target instanceof HTMLElement && shouldRecoverFocus(target)) target.focus({ preventScroll: true })
    }
    return scheduleWebFocusRecovery(focus)
}

export function SegmentedControl<T extends string>({
    options,
    value,
    onChange,
    'aria-label': ariaLabel = 'Filter options',
    idBase,
    controlledPanelId,
    scrollable = false,
    equalWidth = false,
    noWrap = false,
    variant = 'pills',
}: Props<T>) {
    const tabs = variant === 'tabs'
    const generatedId = useId().replace(/[^a-zA-Z0-9_-]/g, '')
    const effectiveIdBase = idBase ?? `segmented-${generatedId}`
    const pendingFocusValue = useRef<T | null>(null)
    const focusRequestId = useRef(0)
    const cancelFocusRecovery = useRef<(() => void) | null>(null)
    const { trackRef, fade, onScroll: updateEdges } = useScrollEdges(scrollable)

    const scheduleSegmentFocus = useCallback((nextValue: T) => {
        const requestId = ++focusRequestId.current
        cancelFocusRecovery.current?.()
        cancelFocusRecovery.current = focusSegment(effectiveIdBase, nextValue, () => focusRequestId.current === requestId)
    }, [effectiveIdBase])

    useEffect(() => () => cancelFocusRecovery.current?.(), [])

    // Scroll the selected segment into view before paint, and again whenever a hidden track gets a width.
    useLayoutEffect(() => {
        const track = trackRef.current
        if (!scrollable || !track || typeof document === 'undefined') return
        let positionedWidth = 0
        const position = () => {
            const width = track.clientWidth
            if (width <= 0 || width === positionedWidth) return
            const segment = document.getElementById(`${effectiveIdBase}-${value}`)
            if (!segment) return
            const left = track.getBoundingClientRect().left
            const box = segment.getBoundingClientRect()
            const overflow = box.left < left + spacing.xl
                ? box.left - left - spacing.xl
                : Math.max(0, box.right - left - width + spacing.xl)
            track.scrollLeft = Math.max(0, Math.min(track.scrollWidth - width, track.scrollLeft + overflow))
            positionedWidth = width
            // ResizeObserver can run a paint later, and restoring the leftmost tabs fires no scroll event.
            updateEdges()
        }
        position()
        if (typeof ResizeObserver === 'undefined') return
        const observer = new ResizeObserver(position)
        observer.observe(track)
        return () => observer.disconnect()
    }, [effectiveIdBase, scrollable, trackRef, updateEdges, value])

    useEffect(() => {
        if (pendingFocusValue.current !== value) return
        pendingFocusValue.current = null
        scheduleSegmentFocus(value)
    }, [scheduleSegmentFocus, value])

    function selectValue(nextValue: T) {
        pendingFocusValue.current = nextValue
        onChange(nextValue)
        scheduleSegmentFocus(nextValue)
    }

    function handleKeyDown(event: KeyboardEvent, index: number) {
        const nextIndex = nextRovingIndex(index, event.key, options.length)
        if (nextIndex == null) return

        event.preventDefault()
        selectValue(options[nextIndex].value)
    }

    const segments = options.map((opt, index) => {
        const active = opt.value === value
        const segmentLabel = opt['aria-label'] ?? (
            typeof opt.badge === 'number'
                ? `${opt.label}, ${opt.badge}`
                : opt.label
        )
        return (
            <button
                type="button"
                key={opt.value}
                id={`${effectiveIdBase}-${opt.value}`}
                onClick={() => selectValue(opt.value)}
                onKeyDown={(event) => handleKeyDown(event, index)}
                role="tab"
                aria-label={segmentLabel}
                aria-selected={active}
                aria-controls={controlledPanelId}
                tabIndex={active ? 0 : -1}
                className={cx(styles.segment, tabs ? styles.tab : styles.pill, !tabs && equalWidth && styles.equal, active && styles.active)}
            >
                <span className={cx(tabs ? styles.tabLabel : styles.pillLabel, active && styles.labelActive)}>
                    {opt.label}
                </span>
                {opt.reserveBadge || typeof opt.badge === 'number' && opt.badge > 0 ? (
                    <Badge size="count" variant="solid" label={opt.badge}
                        color={tabs || active ? colors.primary : colors.bgCard}
                        textColor={tabs || active ? colors.textWhite : colors.textSecondary}
                        style={opt.reserveBadge ? { minWidth: 20, ...typeof opt.badge !== 'number' ? { opacity: 0 } : null } : undefined}
                    />
                ) : null}
            </button>
        )
    })

    const trackClass = cx(styles.track, tabs && styles.tabTrack, (scrollable || noWrap) && styles.noWrap)

    if (scrollable) {
        return (
            <div
                ref={trackRef}
                className={styles.scroller}
                style={fade}
                onScroll={updateEdges}
                role="tablist"
                aria-label={ariaLabel}
                aria-orientation="horizontal"
            >
                <div className={trackClass}>{segments}</div>
            </div>
        )
    }

    return (
        <div className={trackClass} role="tablist" aria-label={ariaLabel} aria-orientation="horizontal">
            {segments}
        </div>
    )
}
