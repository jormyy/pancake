import { useSavedScreenDay } from '@/contexts/saved-screen-day'
import { formatLeagueDate } from '@/lib/timezone'
import { useRef } from 'react'
import { useMeasuredHeightVar } from '@/hooks/use-measured-height-var'
import { useLeagueContext } from '@/contexts/league-context'
import { ErrorBanner } from '@/components/ui'
import { usedScrollSpace } from '@/lib/scroll-space'
import base from './ui/base.module.css'
import styles from './LeagueAccessNotice.module.css'

const retained = '--notice-retained'

function trimRetained(this: HTMLElement) {
    const height = parseFloat(this.style.getPropertyValue(retained))
    const used = usedScrollSpace(this, height)
    if (used === height) return
    if (used) this.style.setProperty(retained, `${used}px`)
    else {
        this.style.removeProperty(retained)
        this.removeEventListener('scroll', trimRetained)
    }
}

// Once the root height shrinks the browser clamps scrollTop immediately. Reserve
// only the part already scrolled into, on that scroller, before changing it.
function retainUsedSpace() {
    for (const node of document.getElementsByClassName(base.noticeScroll)) {
        if (!(node instanceof HTMLElement) || node.scrollTop <= 0 || node.closest('[aria-modal="true"]')) continue
        // When Retry is the last notice, the gap and any navigation clearance disappear with it.
        const reserved = parseFloat(getComputedStyle(node).scrollPaddingBottom)
        const used = usedScrollSpace(node, reserved)
        if (!used || used <= (parseFloat(node.style.getPropertyValue(retained)) || 0)) continue
        node.style.setProperty(retained, `${used}px`)
        node.addEventListener('scroll', trimRetained, { passive: true })
    }
}

export function LeagueAccessNotice() {
    const { memberships, membershipError, online, refresh } = useLeagueContext()
    const overlay = useRef<HTMLDivElement>(null)
    const saved = useSavedScreenDay()
    const date = saved ? ` · ${formatLeagueDate(saved.date)}` : ''
    const visible = memberships.length > 0 && (!online || !!membershipError || !!saved)
    useMeasuredHeightVar(overlay, '--pancake-league-notice-height', visible, retainUsedSpace)
    if (!visible) return null
    return (
        <div ref={overlay} className={styles.overlay} role="status" aria-live="polite" data-offline-fallback={!online && !saved || undefined}>
            {online && membershipError ? <ErrorBanner message={`League access could not be checked. Tap to retry.${date}`} onRetry={() => { void refresh() }} /> : (
                <div className={styles.notice}>
                    <span className={styles.text}>{online ? 'Showing saved data' : 'Offline · showing saved data'}{date}</span>
                </div>
            )}
        </div>
    )
}
