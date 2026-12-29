import { createContext, useCallback, useLayoutEffect, useRef, useState } from 'react'
import { onSessionCachesCleared } from '@/lib/session-cache-registry'
import type { VirtualListRef } from '@/components/ui/VirtualList'
import type { TradePicker } from '@/lib/trade-composer-draft'
import type { TradeRosterPlan } from '@/lib/trades'
import type { TradePage } from './use-trade-view-page'

type Acceptance = { tradeKey: string; plan: TradeRosterPlan; scrollTop: number }
type View = {
    scrollTop: number
    details?: boolean
    review?: number
    analyzerId?: string
    acceptance?: Acceptance
    page?: TradePage
}

// Only a player link creates a return point. A fresh visit, even to the same URL, must start clean.
let last: { key: string; view: View } | undefined
onSessionCachesCleared(() => { last = undefined })

export const BeforeTradePlayer = createContext<(sheet?: { picker?: TradePicker; acceptance?: Acceptance }) => void>(() => {})
export const ReturningPicker = createContext<TradePicker | undefined>(undefined)
export const ReturningAcceptance = createContext<Acceptance | undefined>(undefined)

export function useTradePlayerReturn(key: string) {
    // Keep the consumed snapshot through the loading renders, even if React discards memoized values.
    const [returned] = useState(() => last?.key === key ? last : undefined)
    const view = returned?.key === key ? returned.view : undefined
    useLayoutEffect(() => { if (view && last?.view === view) last = undefined }, [view])
    const top = useRef(view?.scrollTop ?? 0)
    const remember = (state: Partial<View>) => {
        last = { key, view: { ...state, scrollTop: state.scrollTop ?? top.current } }
    }
    const track = useCallback(({ offset }: { offset: number }) => { top.current = offset }, [])
    const restore = useCallback((node: HTMLDivElement | null) => {
        if (!node || !view?.scrollTop) return
        node.scrollTop = view.scrollTop
        top.current = node.scrollTop
    }, [view])
    const restoreList = useCallback((list: VirtualListRef | null) => {
        if (list && view?.scrollTop) list.scrollToOffset({ offset: view.scrollTop })
    }, [view])
    return { view, remember, restore, restoreList, track }
}
