import { createContext, useContext, useLayoutEffect } from 'react'

export const TabHoldsContext = createContext<Set<object> | null>(null)

/** The key of the history entry that a kept tab was last shown at. */
export const TabEntryContext = createContext('')

/**
 * While `active`, the tab around the caller is not kept when the person leaves it, so their next visit starts over.
 * For state that a pause would break: an action in progress whose result a background tab ignores, or an open dialog.
 */
export function useStartsOverOnReturn(active = true) {
    const holds = useContext(TabHoldsContext)
    useLayoutEffect(() => {
        if (!holds || !active) return
        const hold = {}
        holds.add(hold)
        return () => { holds.delete(hold) }
    }, [holds, active])
}

type Outlet = { prepare: (pathname: string) => void; keeps: (pathname: string) => boolean }
let outlet: Outlet | undefined

/** The tabs' outlet says which pages it keeps and how it prepares one. Returns the removal. */
export function onPrepareTab(next: Outlet) {
    outlet = next
    return () => { if (outlet === next) outlet = undefined }
}

/** Call when a tab's link is pressed: a kept page is styled again for display before the click arrives. */
export function prepareTab(pathname: string) {
    outlet?.prepare(pathname)
}

/** True for the page on screen and for every other tab whose page is still built. */
export function keepsTab(pathname: string) {
    return outlet?.keeps(pathname) ?? false
}
