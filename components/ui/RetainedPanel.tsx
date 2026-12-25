import type { PropsWithChildren } from 'react'
import { PanelActivityContext, usePanelActivity } from '@/contexts/panel-activity'
import { spacing } from '@/constants/tokens'

/** Keeps a panel mounted while hidden: inert, hidden from assistive technology, and inactive for its children. */
export function RetainedPanel({ active, children }: PropsWithChildren<{ active: boolean }>) {
    const parentActive = usePanelActivity()
    return (
        <div
            inert={!active}
            aria-hidden={!active}
            style={{ position: 'absolute', inset: spacing.none, display: 'flex', flexDirection: 'column', visibility: active ? 'inherit' : 'hidden' }}
        >
            <PanelActivityContext.Provider value={parentActive && active}>{children}</PanelActivityContext.Provider>
        </div>
    )
}
