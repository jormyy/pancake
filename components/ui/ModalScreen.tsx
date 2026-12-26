import type { ReactNode } from 'react'
import { PageHeader } from './Page'
import styles from './ModalScreen.module.css'

export function ModalScreen({
    title,
    onBack,
    backLabel = 'Back',
    showTitle = true,
    divider = true,
    actions,
    children,
}: {
    title: string
    onBack: () => void
    backLabel?: string
    showTitle?: boolean
    divider?: boolean
    actions?: ReactNode
    children: ReactNode
}) {
    return (
        <div className={styles.container}>
            <PageHeader title={title} onBack={onBack} backLabel={backLabel} actions={actions} showTitle={showTitle} divider={divider} titleIsPageHeading />
            {children}
        </div>
    )
}
