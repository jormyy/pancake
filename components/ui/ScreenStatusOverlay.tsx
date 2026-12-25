import { createContext, forwardRef, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useWindowDimensions } from '@/lib/window-dimensions'
import { breakpoints, layout, spacing } from '@/constants/tokens'
import { ScrollArea } from '@/components/ui/ScrollArea'
import type { domStyle } from '@/lib/dom-style'
import styles from './ScreenStatusOverlay.module.css'

type NativeStyle = Parameters<typeof domStyle>[0]
type StatusValue = { inset: number, bottom: number, setVisible: (visible: boolean) => void, setHeight: (height: number) => void }

const StatusContext = createContext<StatusValue>({ inset: spacing.none, bottom: spacing.none, setVisible: () => {}, setHeight: () => {} })

export function ScreenStatusProvider({ children }: { children: ReactNode }) {
    const { width } = useWindowDimensions()
    const [visible, setVisible] = useState(false)
    const [height, setHeight] = useState(44)
    const bottom = width >= breakpoints.compact ? layout.shell.statusNoticeBottom.regular : layout.shell.statusNoticeBottom.compact
    const value = useMemo(() => ({ inset: visible ? bottom + height + spacing.sm : spacing.none, bottom, setVisible, setHeight }), [visible, bottom, height])
    return <StatusContext.Provider value={value}>{children}</StatusContext.Provider>
}

export function ScreenStatusOverlay({ children }: { children?: ReactNode }) {
    const { bottom, setVisible, setHeight } = useContext(StatusContext)
    const visible = Boolean(children)
    const notice = useRef<HTMLDivElement>(null)
    useLayoutEffect(() => {
        setVisible(visible)
        return () => setVisible(false)
    }, [visible, setVisible])
    // The notice's height reserves room at the bottom of the screen's scroller, as its onLayout did.
    useLayoutEffect(() => {
        const node = notice.current
        if (!visible || !node) return
        const measure = () => setHeight(Math.ceil(node.getBoundingClientRect().height))
        measure()
        if (typeof ResizeObserver === 'undefined') return
        const observer = new ResizeObserver(measure)
        observer.observe(node)
        return () => observer.disconnect()
    }, [visible, setHeight])
    return (
        <div className={visible ? styles.overlay : styles.overlayIdle} style={{ bottom }} data-testid="screen-status-notice" role="status" aria-live="polite">
            {visible ? <div ref={notice} className={styles.notice}>{children}</div> : null}
        </div>
    )
}

/** A React Native or VirtualList scroll event. */
type StatusScrollEvent = { nativeEvent: { contentOffset: { y: number }; contentSize: { height: number }; layoutMeasurement: { height: number } } }

function flatten(style: NativeStyle): Record<string, unknown> {
    if (!style) return {}
    if (Array.isArray(style)) return Object.assign({}, ...style.map(flatten))
    return style as Record<string, unknown>
}

export function useScreenStatusScroll() {
    const { inset } = useContext(StatusContext)
    const [paddingBottom, setPaddingBottom] = useState(inset)
    const metrics = useRef({ offset: 0, content: 0, viewport: 0 })
    const canReduce = useCallback((from: number, to: number) => {
        const { offset, content, viewport } = metrics.current
        return offset <= 0 || offset < Math.max(0, content - viewport - from + to) - 1
    }, [])
    useLayoutEffect(() => {
        setPaddingBottom(previous => inset >= previous || canReduce(previous, inset) ? inset : previous)
    }, [inset, canReduce])
    const onScroll = useCallback((event: StatusScrollEvent) => {
        const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent
        metrics.current = { offset: contentOffset.y, content: contentSize.height, viewport: layoutMeasurement.height }
        setPaddingBottom(previous => inset < previous && canReduce(previous, inset) ? inset : previous)
    }, [inset, canReduce])
    const contentStyle = useCallback(<S extends NativeStyle>(style?: S): S | [S | undefined, { paddingBottom: number }] | undefined => {
        if (!paddingBottom) return style
        const flat = flatten(style)
        const existing = flat.paddingBottom ?? flat.paddingVertical ?? flat.padding ?? spacing.none
        return [style, { paddingBottom: (typeof existing === 'number' ? existing : spacing.none) + paddingBottom }]
    }, [paddingBottom])
    return { paddingBottom, onScroll, contentStyle }
}

type ScrollViewProps = {
    children?: ReactNode
    /** React Native styles from callers that have not converted yet. */
    style?: NativeStyle
    contentContainerStyle?: NativeStyle
    onScroll?: (event: StatusScrollEvent) => void
    /** react-native-web renders no pull-to-refresh control; the prop stays for callers that still pass one. */
    refreshControl?: ReactNode
    testID?: string
}

/** A screen's vertical scroller that leaves room for the status notice, in react-native-web's ScrollView box. */
export const ScreenStatusScrollView = forwardRef<HTMLDivElement, ScrollViewProps>(function ScreenStatusScrollView({ children, style, contentContainerStyle, onScroll, testID }, ref) {
    const status = useScreenStatusScroll()
    return (
        <ScrollArea ref={ref} style={style} contentStyle={status.contentStyle(contentContainerStyle)} testID={testID} onScroll={event => {
            const node = event.currentTarget
            const scroll = { nativeEvent: {
                contentOffset: { x: node.scrollLeft, y: node.scrollTop },
                contentSize: { width: node.scrollWidth, height: node.scrollHeight },
                layoutMeasurement: { width: node.clientWidth, height: node.clientHeight },
            } }
            status.onScroll(scroll)
            onScroll?.(scroll)
        }}>{children}</ScrollArea>
    )
})
