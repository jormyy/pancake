import { useEffect, useMemo, useRef } from 'react'
import { sessionGeneration } from '@/lib/session-cache-registry'

export type ScopeTicket = {
    readonly live: () => boolean
    /** The identity never changed, also once the screen is gone. */
    readonly same: () => boolean
    readonly commit: (apply: () => void) => boolean
}

type Condition = () => boolean

export type Scope = {
    readonly ticket: (also?: Condition) => ScopeTicket
    readonly latest: (also?: Condition) => ScopeTicket
    readonly supersede: () => void
}

export function useScope(...identity: readonly unknown[]): Scope {
    const key = JSON.stringify(identity)
    const state = useRef({ key, changes: 0, mounted: false, latest: 0 })
    if (state.current.key !== key) state.current = { ...state.current, key, changes: state.current.changes + 1, latest: state.current.latest + 1 }
    useEffect(() => {
        state.current.mounted = true
        return () => {
            state.current.mounted = false
            state.current.latest += 1
        }
    }, [])
    return useMemo(() => {
        const issue = (newest: boolean, also?: Condition): ScopeTicket => {
            const session = sessionGeneration()
            const turn = newest ? ++state.current.latest : null
            const changes = state.current.changes
            const same = () => state.current.changes === changes && sessionGeneration() === session
            const live = () => state.current.mounted && state.current.key === key && sessionGeneration() === session
                && (turn === null || state.current.latest === turn) && (also?.() ?? true)
            return { live, same, commit: apply => live() && (apply(), true) }
        }
        return {
            ticket: also => issue(false, also),
            latest: also => issue(true, also),
            supersede: () => { state.current.latest += 1 },
        }
    }, [key])
}
