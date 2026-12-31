import { useEffect, useReducer, useSyncExternalStore } from 'react'
import { serverClockOffset, subscribeServerClock } from '@/lib/server-clock'

// A deadline can pass without a write or a realtime event, including while another tab is open.
export function useOfferClock(deadlines: readonly (string | null)[]) {
    const offset = useSyncExternalStore(subscribeServerClock, serverClockOffset, serverClockOffset)
    const [revision, tick] = useReducer(n => n + 1, 0)
    const now = Date.now() + offset
    let next = Infinity
    for (const value of deadlines) {
        if (!value) continue
        const time = Date.parse(value)
        if (time > now && time < next) next = time
    }
    useEffect(() => {
        if (!Number.isFinite(next)) return
        const timer = setTimeout(tick, Math.min(2_147_483_647, next - Date.now() - offset))
        return () => clearTimeout(timer)
    }, [next, offset, revision])
    return now
}
