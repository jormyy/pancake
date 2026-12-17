import { compareTradeTotals, curveTradeValue, scoreTradeSides, TRADE_FORMULA_VERSION, type DynastyTradeAnalysis, type DynastyTradeTeamResult } from '@pancake/core'
import type { Trade } from '@/lib/trades'

export type TradeEstimateQuote = {
    id: string
    analysis: DynastyTradeAnalysis
    modelVersion: string
    inputVersion: string
    createdAt: string
    expiresAt: string
    seasonYear: number
}

export type TradeEstimateSummary = {
    quoteId: string
    modelVersion: string
    inputVersion: string
    createdAt: string
    teams: DynastyTradeTeamResult[]
    assets?: DynastyTradeAnalysis['assets']
}

export type TradeRevaluation = Omit<TradeEstimateQuote, 'id'> & { tradeId: string }

export function formatTradeValue(value: number): string {
    return String(Number(value.toFixed(2)))
}

export function tradeComparison(teams: DynastyTradeTeamResult[]) {
    const totals = teams.map(team => ({ memberId: team.memberId,
        total: team.adjustedValue ?? team.valuesReceived + team.rosterSlotEffect,
        net: team.netValue ?? team.valuesReceived - team.valuesSent + team.rosterSlotEffect }))
    const comparisons = teams.map((team, index) => compareTradeTotals([team.valuesSent, totals[index].total]))
    const comparison = teams.length === 2 ? compareTradeTotals(totals.map(team => team.total))
        : { gapPercent: Math.max(0, ...comparisons.map(result => result.gapPercent)), fair: comparisons.every(result => result.fair) }
    const winner = [...totals].sort((a, b) => b.net - a.net)[0]?.memberId ?? null
    return { ...comparison, totals, winnerMemberId: comparison.fair ? null : winner }
}

type RoutedItem = Trade['routedItems'][number]
const finite = (value: number | null | undefined): value is number => typeof value === 'number' && Number.isFinite(value)
const assetId = (item: RoutedItem) => item.kind === 'player' ? item.playerId : item.kind === 'pick' ? item.pickId : `faab:${item.fromMemberId}:${item.toMemberId}`

function scoreTeam(trade: Trade, values: number[], memberId: string, rosterSlotEffect: number) {
    const side = (direction: 'fromMemberId' | 'toMemberId', faab: boolean) => values.filter((_, index) =>
        trade.routedItems[index][direction] === memberId && (trade.routedItems[index].kind === 'faab') === faab)
    return scoreTradeSides(side('fromMemberId', false), side('toMemberId', false), rosterSlotEffect,
        side('fromMemberId', true).reduce((sum, value) => sum + value, 0), side('toMemberId', true).reduce((sum, value) => sum + value, 0))
}

// New slot odds reprice a pick each day, and a set draft slot prices it by its tier at once, while an open offer's
// saved estimate keeps the price it was valued at until the offer is valued again. Until then its totals take each
// pick's current price, with everything else and each team's roster effect as saved. Picks never count toward the
// roster effect, so it stays right. A settled trade keeps the totals it was decided on.
function repricedTeams(trade: Trade, savedTeams: DynastyTradeTeamResult[]): DynastyTradeTeamResult[] {
    if (trade.status !== 'pending' && trade.status !== 'accepted') return savedTeams
    let repriced = false
    const values = trade.routedItems.map(item => {
        const saved = trade.estimate?.assets?.find(asset => asset.assetId === assetId(item))?.values.overall
        if (item.kind !== 'pick' || !finite(item.tradeValue) || !finite(saved)) return saved ?? item.tradeValue
        if (item.tradeValue !== saved) repriced = true
        return item.tradeValue
    })
    if (!repriced || !values.every(finite)) return savedTeams
    return savedTeams.map(team => {
        const score = scoreTeam(trade, values, team.memberId, team.rosterSlotEffect)
        return { ...team, valuesSent: score.valuesSent, valuesReceived: score.valuesReceived, adjustedValue: score.adjustedReceived,
            netValue: score.netValue, longTermValue: Number((score.valuesReceived - score.valuesSent).toFixed(6)),
            gapPercent: score.gapPercent, fair: score.fair, impact: score.impact }
    })
}

export function displayedTradeValues(trade: Trade, memberId: string) {
    const perspective = memberId === trade.proposerMemberId || memberId === trade.recipientMemberId || trade.participants.some(member => member.memberId === memberId) ? memberId : trade.proposerMemberId
    const savedTeams = trade.estimate?.modelVersion === TRADE_FORMULA_VERSION ? repricedTeams(trade, trade.estimate.teams) : null
    const saved = savedTeams?.find(team => team.memberId === perspective)
    if (saved) return { ...saved, comparison: tradeComparison(savedTeams!) }
    if (!trade.routedItems.length) return null
    const values = trade.routedItems.map(item => item.tradeValue ?? trade.estimate?.assets?.find(asset => asset.assetId === assetId(item))?.values.overall)
    if (!values.every(finite)) return null
    const teams = [...new Set(trade.routedItems.flatMap(item => [item.fromMemberId, item.toMemberId]))].map(id => {
        const score = scoreTeam(trade, values, id, 0)
        return { memberId: id, ...score, adjustedValue: score.adjustedReceived, rosterSlotEffect: 0,
            replacementEffect: 0, shortTermPoints: 0, longTermValue: score.netValue }
    })
    const team = teams.find(team => team.memberId === perspective)
    return team ? { ...team, comparison: tradeComparison(teams) } : null
}

export function curvedAssetValue(asset: DynastyTradeAnalysis['assets'][number], strategy: DynastyTradeAnalysis['strategy']) {
    return asset.kind === 'faab' ? asset.values[strategy] : curveTradeValue(asset.values[strategy])
}
