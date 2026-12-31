import { createContext, useLayoutEffect, useSyncExternalStore } from 'react'

export const SavedScreenTab = createContext<string | null>(null)

// The access notice is outside the tab outlet. Only the visible Activity has layout effects.
let visible: { tab: string; date: string } | null = null
const listeners = new Set<() => void>()
function subscribe(listener: () => void) {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
}
function publish(next: typeof visible) {
    visible = next
    for (const listener of listeners) listener()
}

export function useShownDay(tab: string | null, date?: string) {
    useLayoutEffect(() => {
        if (!tab || !date) return
        const shown = { tab, date }
        publish(shown)
        return () => { if (visible === shown) publish(null) }
    }, [tab, date])
}

export function useSavedScreenDay() {
    return useSyncExternalStore(subscribe, () => visible, () => null)
}
