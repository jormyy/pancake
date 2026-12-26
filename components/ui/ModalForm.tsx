import { Fragment, type ReactNode } from 'react'
import { usePageMetrics } from '@/components/ui'
import { useWebViewport } from '@/hooks/use-web-viewport'
import { ScrollArea } from './ScrollArea'
import styles from './ModalForm.module.css'

export function useCompactFormLayout() {
    const { viewportWidth, viewportHeight } = useWebViewport()
    return viewportWidth > viewportHeight && viewportHeight < 520
}

/** React Native styles for the converted Input's container, which still takes them. */
export const modalFormStyles = {
    compactField: { flex: 1, minWidth: 0 },
}

export function ModalForm({ compact, rowFields, children, error }: {
    compact: boolean
    rowFields: ReactNode[]
    children?: ReactNode
    error?: string | null
}) {
    const { padX } = usePageMetrics()
    const fields = rowFields.map((field, index) => <Fragment key={index}>{field}</Fragment>)
    return (
        <div className={styles.flex1}>
            <ScrollArea contentClassName={compact ? styles.compactInner : styles.inner} contentStyle={{ paddingHorizontal: padX }}>
                {compact ? <div className={styles.compactFormRow}>{fields}</div> : fields}
                {children}
                {error ? <span className={styles.error}>{error}</span> : null}
            </ScrollArea>
        </div>
    )
}
