import { pickLabel, pickSlot } from '@/lib/picks'
import type { Trade, TradePickItem } from '@/lib/trades'

type LabelledPick = Omit<TradePickItem, 'kind' | 'pickId'> & Partial<Pick<TradePickItem, 'kind' | 'pickId'>>

export type TradePickContext = {
    viewerMemberId: string
    memberNames: Readonly<Record<string, string>>
}

export function tradePickContext(trade: Pick<Trade, 'participants' | 'proposerMemberId' | 'proposerTeamName' | 'recipientMemberId' | 'recipientTeamName'>, viewerMemberId: string): TradePickContext {
    return {
        viewerMemberId,
        memberNames: {
            [trade.proposerMemberId]: trade.proposerTeamName,
            [trade.recipientMemberId]: trade.recipientTeamName,
            ...Object.fromEntries(trade.participants.map(participant => [participant.memberId, participant.teamName])),
        },
    }
}

// The pick's name, its slot and the rest of the label, so a screen can draw the slot muted between them.
export function tradePickLabelParts(pick: LabelledPick, context?: TradePickContext, showDirection = true) {
    const origin = ` (orig. ${pick.originalTeamName})`
    const memberName = (memberId: string | null | undefined) => memberId && memberId === context?.viewerMemberId
        ? 'You' : memberId && context?.memberNames[memberId] || 'Unknown team'
    const rest = showDirection ? `${origin} — from ${memberName(pick.fromMemberId)} → to ${memberName(pick.toMemberId)}` : origin
    return { name: pickLabel(pick.seasonYear, pick.round), slot: pickSlot(pick), rest }
}

export function tradePickLabel(pick: LabelledPick, context?: TradePickContext, showDirection = true): string {
    const { name, slot, rest } = tradePickLabelParts(pick, context, showDirection)
    return `${name}${slot ? ` ${slot.text}` : ''}${rest}`
}

export function tradePickSpokenLabel(pick: LabelledPick, context?: TradePickContext, showDirection = true): string {
    const { name, slot, rest } = tradePickLabelParts(pick, context, showDirection)
    return `${name}${slot ? ` (${slot.spoken})` : ''}${rest}`
}

// Trade analysis names a pick's original team after a dot, as the valuation service's own label does.
export function tradeAnalysisPickLabel(pick: LabelledPick): string {
    const { name, slot } = tradePickLabelParts(pick, undefined, false)
    return `${name}${slot ? ` ${slot.text}` : ''} · ${pick.originalTeamName}`
}
