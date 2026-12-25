import { forwardRef, type ReactNode, type UIEventHandler } from 'react'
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
    testID?: string
    busy?: boolean
}

/** A vertical scroller laid out like react-native-web's ScrollView: the outer box scrolls, the inner box holds content. */
export const ScrollArea = forwardRef<HTMLDivElement, Props>(function ScrollArea({ children, className, contentClassName, style, contentStyle, onScroll, testID, busy }, ref) {
    return (
        <div ref={ref} className={cx(styles.scroller, className)} style={domStyle(style)} onScroll={onScroll} data-testid={testID} aria-busy={busy}>
            <div className={cx(styles.content, contentClassName)} style={domStyle(contentStyle)}>{children}</div>
        </div>
    )
})
