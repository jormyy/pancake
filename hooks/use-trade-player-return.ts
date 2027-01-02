import { createContext, useCallback, useLayoutEffect, useRef, useState } from 'react'
import { onSessionCachesCleared } from '@/lib/session-cache-registry'
import type { ScrollMetrics, VirtualListRef } from '@/components/ui/VirtualList'
import type { TradePicker } from '@/lib/trade-composer-draft'
import type { TradeRosterPlan } from '@/lib/trades'
import type { TradePage } from './use-trade-view-page'

type Acceptance = { tradeKey: string; plan: TradeRosterPlan; scrollTop: number }
type View = {
    scrollTop: number
    endSpace?: number
    details?: boolean
    review?: number
    analyzerId?: string
    acceptance?: Acceptance
    page?: TradePage
    profileFocus?: { rowId: string; label: string }
}

// Only a player link creates a return point. A fresh visit, even to the same URL, must start clean.
let last: { key: string; view: View } | undefined
onSessionCachesCleared(() => { last = undefined })

export const BeforeTradePlayer = createContext<(sheet?: { picker?: TradePicker; acceptance?: Acceptance }) => void>(() => {})
export const ReturningPicker = createContext<TradePicker | undefined>(undefined)
export const ReturningAcceptance = createContext<Acceptance | undefined>(undefined)

export function useTradePlayerReturn(key: string, listKey = key) {
    // Keep the consumed snapshot through the loading renders, even if React discards memoized values.
    const [returned] = useState(() => last?.key === key ? last : undefined)
    const view = returned?.key === key ? returned.view : undefined
    useLayoutEffect(() => { if (view && last?.view === view) last = undefined }, [view])
    const top = useRef(view?.scrollTop ?? 0)
    // A kept list can receive a new history entry without moving. Only its used padding follows it, not a sheet.
    const [space, setSpace] = useState({ listKey, value: view?.endSpace ?? 0 })
    const end = useRef(space.value)
    const extraSpace = space.listKey === listKey ? space.value : 0
    useLayoutEffect(() => {
        if (space.listKey === listKey) return
        top.current = 0
        end.current = 0
        setSpace({ listKey, value: 0 })
    }, [space.listKey, listKey])
    const remember = (state: Partial<View>) => {
        const focused = document.querySelector('button:focus-visible')
        const rowId = focused?.closest('[id^="player-return-"]')?.id
        const label = focused?.getAttribute('aria-label')
        last = { key, view: { endSpace: end.current, profileFocus: rowId && label ? { rowId, label } : undefined,
            ...state, scrollTop: state.scrollTop ?? top.current } }
    }
    const track = useCallback(({ offset, viewportHeight, contentHeight }: ScrollMetrics, padding = 0) => {
        const maximum = contentHeight - viewportHeight
        if (!viewportHeight || offset < 0 || offset > maximum) return
        top.current = offset
        // Recreate only the notice space actually scrolled into. An elastic overscroll cannot grow it.
        end.current = offset ? Math.max(0, Math.max(padding, extraSpace) - Math.floor(maximum - offset)) : 0
        if (end.current < extraSpace) setSpace({ listKey, value: end.current })
    }, [extraSpace, listKey])
    const restoreList = useCallback((list: VirtualListRef | null) => {
        if (!list || !view) return
        list.scrollToOffset({ offset: view.scrollTop })
        const focus = view.profileFocus
        if (!focus) return
        const apply = () => {
            const row = document.getElementById(focus.rowId)
            row?.querySelector<HTMLButtonElement>(`button[aria-label="${CSS.escape(focus.label)}"]`)?.focus({ preventScroll: true })
            return Boolean(row)
        }
        // A long list mounts the rows at this offset in the render that follows.
        if (!apply()) requestAnimationFrame(apply)
    }, [view])
    const restore = useCallback((node: HTMLDivElement | null) => {
        if (!node || !view?.scrollTop) return
        node.scrollTop = view.scrollTop
        top.current = node.scrollTop
    }, [view])
    return { view, remember, restore, track, restoreList, extraSpace }
}
