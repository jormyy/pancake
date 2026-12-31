import { orderTradeAssets, tradeRosterAssetOrder } from '@/lib/trade-assets'
import type { RosterPlayer } from '@/lib/roster'
import type { Trade, TradeBlockItem, TradePickItem } from '@/lib/trades'
import type { TradeTabKey } from '@/lib/trade-ui-model'
import { isTradeHistoryForMember } from '@/lib/trade-perspective'
import { offerSection, type OfferRules } from '@/lib/trade-offers'

export type TradeListItem =
    | { _type: 'trade'; trade: Trade }
    | { _type: 'header'; label: string; count?: number }
    | { _type: 'empty'; key: string; message: string }
    | { _type: 'blockItem'; item: TradeBlockItem }
    | { _type: 'blockPlayer'; player: RosterPlayer }
    | { _type: 'blockPick'; pick: TradePickItem }

type TradeListInput = {
    tab: TradeTabKey
    waitingCount?: number
    fixTrades?: Trade[]
    reviewTrades?: Trade[]
    vetoableTrades: Trade[]
    incomingTrades: Trade[]
    outgoingTrades: Trade[]
    historyTrades: Trade[]
    picks: TradePickItem[]
    tradesLoading: boolean
    tradesSettled?: boolean

    tradesError?: boolean
    myBlockItems: TradeBlockItem[]
    blockLoading: boolean
    blockSettled?: boolean
    blockError?: boolean
    blockRoster: RosterPlayer[]
    leagueBlockItems: TradeBlockItem[]
}

type TradeScreenSections = Required<Pick<TradeListInput,
    'vetoableTrades' | 'incomingTrades' | 'outgoingTrades' | 'historyTrades' | 'myBlockItems' | 'fixTrades' | 'reviewTrades'>>

export function selectTradeScreenSections(
    trades: Trade[],
    blockItems: TradeBlockItem[],
    memberId: string,
    rules?: OfferRules,
): TradeScreenSections {
    const sections: TradeScreenSections = {
        vetoableTrades: [],
        fixTrades: [],
        reviewTrades: [],
        incomingTrades: [],
        outgoingTrades: [],
        historyTrades: [],
        myBlockItems: [],
    }
    for (const trade of trades) {
        const section = offerSection(trade, memberId, rules)
        if (section) sections[section].push(trade)
        if (isTradeHistoryForMember(trade, memberId)) sections.historyTrades.push(trade)
    }
    for (const item of blockItems) {
        if (item.memberId === memberId) sections.myBlockItems.push(item)
    }
    return sections
}

type TradeScreenModelInput = Omit<TradeListInput, keyof TradeScreenSections> & {
    rules?: OfferRules
    trades: Trade[]
    historyTrades?: Trade[]
    blockItems: TradeBlockItem[]
    memberId: string
}

export function buildTradeScreenModel(input: TradeScreenModelInput) {
    const selected = selectTradeScreenSections(input.trades, input.blockItems, input.memberId, input.rules)
    const sections = { ...selected, historyTrades: input.historyTrades ?? selected.historyTrades }
    return {
        ...sections,
        listData: buildTradeList({ ...input, ...sections }),
    }
}

export function tradeListKey(item: TradeListItem, _index: number): string {
    if (item._type === 'header') return `header-${item.label}`
    if (item._type === 'empty') return `empty-${item.key}`
    if (item._type === 'trade') return `trade-${item.trade.id}`
    if (item._type === 'blockItem') return `block-${item.item.id}`
    if (item._type === 'blockPlayer') return `block-player-${item.player.players.id}`
    return `block-pick-${item.pick.pickId}`
}


type TradeScreenResource = 'block' | 'trades' | 'history'

export function tradeScreenResource(tab: TradeTabKey): TradeScreenResource {
    if (tab === 'block') return 'block'
    if (tab === 'history') return 'history'
    return 'trades'
}

export function buildTradeList(input: TradeListInput): TradeListItem[] {
    const result: TradeListItem[] = []
    if (input.tab === 'offers') {
        const group = (label: string, trades?: Trade[], count?: number) => {
            if (!trades?.length) return
            result.push({ _type: 'header', label, count })
            trades.forEach(trade => result.push({ _type: 'trade', trade }))
        }
        group('Veto window', input.vetoableTrades)
        group('Roster fixes', input.fixTrades)
        group('Incoming', input.incomingTrades)
        group('Waiting on others', input.outgoingTrades, input.waitingCount)
        group('Under review', input.reviewTrades)
        return result
    }
    if (input.tab === 'block') {
        const myBlockIds = new Set<string>()
        const myBlockPlayerIds = new Set<string>()
        const myBlockPickIds = new Set<string>()
        for (let i = 0; i < input.myBlockItems.length; i++) {
            const item = input.myBlockItems[i]
            myBlockIds.add(item.id)
            if (item.asset.kind === 'player') myBlockPlayerIds.add(item.asset.playerId)
            else if (item.asset.kind === 'pick') myBlockPickIds.add(item.asset.pickId)
        }
        const leagueListings = orderTradeAssets(input.leagueBlockItems.filter((item) => !myBlockIds.has(item.id)), item => item.asset)
        result.push({ _type: 'header', label: 'League listings' })
        for (let i = 0; i < leagueListings.length; i++) result.push({ _type: 'blockItem', item: leagueListings[i] })
        if (leagueListings.length === 0 && (input.blockSettled || (!input.blockLoading && !input.blockError))) {
            result.push({ _type: 'empty', key: 'league-block-listings', message: 'No league listings yet.' })
        }
        result.push({ _type: 'header', label: 'Your listings' })
        const orderedMine = orderTradeAssets(input.myBlockItems, item => item.asset)
        for (let i = 0; i < orderedMine.length; i++) result.push({ _type: 'blockItem', item: orderedMine[i] })
        if (input.myBlockItems.length === 0 && (input.blockSettled || (!input.blockLoading && !input.blockError))) {
            result.push({ _type: 'empty', key: 'my-block-listings', message: 'No listings yet.' })
        }
        if (input.blockRoster.length > 0) {
            result.push({ _type: 'header', label: 'List players' })
            const orderedRoster = orderTradeAssets(input.blockRoster, tradeRosterAssetOrder)
            for (let i = 0; i < orderedRoster.length; i++) {
                const player = orderedRoster[i]
                if (!myBlockPlayerIds.has(player.players.id)) result.push({ _type: 'blockPlayer', player })
            }
        }
        if (input.picks.length > 0) {
            result.push({ _type: 'header', label: 'List picks' })
            const orderedPicks = orderTradeAssets(input.picks)
            for (let i = 0; i < orderedPicks.length; i++) {
                const pick = orderedPicks[i]
                if (!myBlockPickIds.has(pick.pickId)) result.push({ _type: 'blockPick', pick })
            }
        }
        return result
    }
    input.historyTrades.forEach((trade) => result.push({ _type: 'trade', trade }))
    if (input.historyTrades.length === 0 && (input.tradesSettled || (!input.tradesLoading && !input.tradesError))) {
        result.push({ _type: 'empty', key: 'trade-history', message: 'No completed trades yet.' })
    }
    return result
}

export type TradeCardEdges = { first: boolean[]; last: boolean[] }

export function tradeCardEdges(items: TradeListItem[]): TradeCardEdges {
    const grouped = items.some((item) => item._type === 'header')
    const first: boolean[] = []
    const last: boolean[] = []
    items.forEach((item, index) => {
        first.push(grouped ? item._type === 'header' : true)
        const next = items[index + 1]
        last.push(!grouped || !next || next._type === 'header')
    })
    return { first, last }
}
