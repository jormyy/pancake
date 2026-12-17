import { storedDraftYear } from '@/lib/picks'
import type { LabelledPick } from '@/lib/trade-pick-label'

export type HistoryStanding = {
    memberId: string
    teamName: string
    finalRank: number
    regularSeasonRank: number
    wins: number
    losses: number
    ties: number
    pointsFor: number
    pointsAgainst: number
    playoffResult: string
}

export type SeasonHistory = {
    id: string
    year: number
    champion: { memberId: string; teamName: string } | null
    standings: HistoryStanding[]
    stats: { teams: number; games: number; pointsFor: number }
}

export type TradeSeason = {
    id: string
    year: number
    isCurrent: boolean
    count: number
    withoutManagers: number
}

export type HistoryTradeAsset = {
    kind: 'player' | 'pick' | 'faab'
    label: string
    seasonYear?: number
    round?: number
    originalTeamName?: string
    projectedSlot?: number | null
    draftSlot?: number | null
}

type HistoryTradeParticipant = {
    memberId: string
    teamName: string
    received: HistoryTradeAsset[]
}

export type CompletedTradeHistory = {
    id: string
    seasonId?: string
    completedAt: string
    participants: HistoryTradeParticipant[]
}

export type ManagerTradeCount = {
    memberId: string
    teamName: string
    count: number
    seasonCounts?: Record<string, number>
}

// A pick reads as it does on trade screens, with its slot; an older server sends only the plain label.
export function historyAssetPick(asset: HistoryTradeAsset): LabelledPick | null {
    return asset.kind === 'pick' && asset.seasonYear != null && asset.round != null
        ? { seasonYear: storedDraftYear(asset.seasonYear), round: asset.round, originalTeamName: asset.originalTeamName ?? 'Team',
            projectedSlot: asset.projectedSlot, draftSlot: asset.draftSlot }
        : null
}
