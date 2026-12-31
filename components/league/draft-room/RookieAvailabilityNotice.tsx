import type { ReactNode } from 'react'
import { ScreenStatusOverlay, ScreenStatusProvider, useScreenStatusScroll } from '@/components/ui/ScreenStatusOverlay'
import styles from '../draftPanel.module.css'

type Props = { children: ReactNode; preparing?: boolean }

// The live list can lend space at the bottom. Preparation may have only one row, so use the header's spare space.
function NoticeDock({ children, preparing }: Props) {
    const { paddingBottom } = useScreenStatusScroll()
    return <div className={preparing ? styles.preparationNotice : styles.roomNotice} style={{ height: paddingBottom }}>
        <ScreenStatusOverlay>{children}</ScreenStatusOverlay>
    </div>
}

export function RookieAvailabilityNotice(props: Props) {
    return <ScreenStatusProvider><NoticeDock {...props} /></ScreenStatusProvider>
}
