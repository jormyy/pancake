import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { cx } from '@/lib/cx'
import { domStyle } from '@/lib/dom-style'
import { sessionGeneration } from '@/lib/session-cache-registry'
import styles from './DeferredContent.module.css'

export function DeferredContent({ ready, children, style, className, fallback, busy = !ready }: {
    ready: boolean
    busy?: boolean
    children?: ReactNode
    fallback?: ReactNode
    className?: string
    /** A React Native style from a caller that has not converted yet. */
    style?: Parameters<typeof domStyle>[0]
}) {
    const identity = String(sessionGeneration())
    const previous = useRef<{ identity: string; children: ReactNode }>({ identity, children: null })
    if (previous.current.identity !== identity) previous.current = { identity, children: null }
    useLayoutEffect(() => {
        if (ready) previous.current = { identity, children }
    }, [ready, identity, children])
    return (
        <div inert={!ready} className={cx(ready ? styles.root : styles.waiting, className)} style={domStyle(style)} aria-busy={busy || !ready}>
            {ready ? children : previous.current.children ?? fallback}
        </div>
    )
}
