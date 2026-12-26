import { forwardRef, type ReactNode, type TouchEventHandler, type UIEventHandler } from 'react'
import { cx } from '@/lib/cx'
import { domStyle } from '@/lib/dom-style'
import styles from './ScrollArea.module.css'

type NativeStyle = Parameters<typeof domStyle>[0]

type Props = {
    children?: ReactNode
    className?: string
    contentClassName?: string
    /** React Native styles from callers that have not converted yet. */
    style?: NativeStyle
    contentStyle?: NativeStyle
    onScroll?: UIEventHandler<HTMLDivElement>
    onTouchStart?: TouchEventHandler<HTMLDivElement>
    onTouchMove?: TouchEventHandler<HTMLDivElement>
    onTouchEnd?: TouchEventHandler<HTMLDivElement>
    onTouchCancel?: TouchEventHandler<HTMLDivElement>
    testID?: string
    busy?: boolean
    'aria-hidden'?: boolean
}

/** A vertical scroller laid out like react-native-web's ScrollView: the outer box scrolls, the inner box holds content. */
export const ScrollArea = forwardRef<HTMLDivElement, Props>(function ScrollArea({ children, className, contentClassName, style, contentStyle, onScroll, onTouchStart, onTouchMove, onTouchEnd, onTouchCancel, testID, busy, 'aria-hidden': ariaHidden }, ref) {
    return (
        <div ref={ref} className={cx(styles.scroller, className)} style={domStyle(style)} onScroll={onScroll} data-testid={testID} aria-busy={busy} aria-hidden={ariaHidden}
            onTouchStart={onTouchStart} onTouchMove={onTouchMove} onTouchEnd={onTouchEnd} onTouchCancel={onTouchCancel}>
            <div className={cx(styles.content, contentClassName)} style={domStyle(contentStyle)}>{children}</div>
        </div>
    )
})
