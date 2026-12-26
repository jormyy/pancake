import { forwardRef, type ReactNode, type TouchEventHandler, type UIEventHandler, type CSSProperties } from 'react'
import { cx } from '@/lib/cx'
import styles from './ScrollArea.module.css'


type Props = {
    children?: ReactNode
    className?: string
    contentClassName?: string
    style?: CSSProperties
    contentStyle?: CSSProperties
    onScroll?: UIEventHandler<HTMLDivElement>
    onTouchStart?: TouchEventHandler<HTMLDivElement>
    onTouchMove?: TouchEventHandler<HTMLDivElement>
    onTouchEnd?: TouchEventHandler<HTMLDivElement>
    onTouchCancel?: TouchEventHandler<HTMLDivElement>
    'data-testid'?: string
    busy?: boolean
    'aria-hidden'?: boolean
}

/** A vertical scroller laid out like react-native-web's ScrollView: the outer box scrolls, the inner box holds content. */
export const ScrollArea = forwardRef<HTMLDivElement, Props>(function ScrollArea({ children, className, contentClassName, style, contentStyle, onScroll, onTouchStart, onTouchMove, onTouchEnd, onTouchCancel, 'data-testid': testId, busy, 'aria-hidden': ariaHidden }, ref) {
    return (
        <div ref={ref} className={cx(styles.scroller, className)} style={style} onScroll={onScroll} data-testid={testId} aria-busy={busy} aria-hidden={ariaHidden}
            onTouchStart={onTouchStart} onTouchMove={onTouchMove} onTouchEnd={onTouchEnd} onTouchCancel={onTouchCancel}>
            <div className={cx(styles.content, contentClassName)} style={contentStyle}>{children}</div>
        </div>
    )
})
