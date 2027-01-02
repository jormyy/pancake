import { useCallback, useRef } from 'react'
import { showAlert } from '@/lib/alert'
import { sameRosterLimits, staleRosterLimitsNotice, type RosterLimits } from '@/lib/roster-capacity'

export function sayLimitsLoading(): void {
    const notice = staleRosterLimitsNotice(null)
    showAlert(notice.title, notice.message)
}

/** Checks an action's limits against the last ones known, and says so if they changed. Loading them again is not a change. */
export function useLimitsStillHold(limits: RosterLimits | null) {
    const known = useRef(limits)
    if (limits) known.current = limits
    return useCallback((expected: RosterLimits | null) => {
        if (sameRosterLimits(expected, known.current)) return true
        const notice = staleRosterLimitsNotice(known.current)
        showAlert(notice.title, notice.message)
        return false
    }, [])
}
