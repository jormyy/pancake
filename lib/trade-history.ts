import type { TradeStatus } from '@pancake/core'

type HistoryStatus = Exclude<TradeStatus, 'pending'>
export const historyStatuses: readonly HistoryStatus[] = ['completed', 'accepted', 'rejected', 'withdrawn', 'vetoed', 'expired', 'countered', 'edited']
export type HistoryFilters = { statuses: readonly HistoryStatus[]; mine: boolean; search: string }
export const openingHistory: HistoryFilters = { statuses: historyStatuses.slice(0, 2), mine: false, search: '' }
