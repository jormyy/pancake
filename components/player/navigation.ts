import type { ComponentProps } from 'react'
import type { PlayerHeader } from './PlayerHeader'
import type { PlayerRow } from '@/lib/players'

type HeaderPlayer = ComponentProps<typeof PlayerHeader>['player'] & { id: string }

export function readPlayerHeader(playerId: string, encoded: string | undefined): HeaderPlayer | null {
    if (!encoded || encoded.length > 2048) return null
    try {
        const value: Record<string, unknown> = JSON.parse(encoded)
        if (!value || typeof value !== 'object' || Array.isArray(value)
            || value.id !== playerId || typeof value.display_name !== 'string' || !value.display_name.trim()) return null
        if (value.eligible_positions != null && (!Array.isArray(value.eligible_positions)
            || !value.eligible_positions.every(position => typeof position === 'string'))) return null
        const text = (field: string) => typeof value[field] === 'string' ? value[field] : null
        const integer = (field: string) => typeof value[field] === 'number' && Number.isSafeInteger(value[field]) && value[field] >= 0 ? value[field] : null
        return {
            id: playerId, display_name: value.display_name, nba_team: text('nba_team'),
            position: text('position'), eligible_positions: value.eligible_positions ?? [],
            jersey_number: text('jersey_number'), injury_status: text('injury_status'),
            dynasty_rank: integer('dynasty_rank'), headshot_url: text('headshot_url'),
            dynasty_rank_source: text('dynasty_rank_source'), dynasty_rank_fetched_at: text('dynasty_rank_fetched_at'),
            nba_id: text('nba_id'), years_exp: integer('years_exp'), career_regular_season_games: integer('career_regular_season_games'),
            birthdate: text('birthdate'),
        }
    } catch {
        return null
    }
}

export function playerDetailRoute(player: PlayerRow, pickupPossible = false) {
    return {
        pathname: '/player/[id]' as const,
        params: {
            id: player.id,
            ...(pickupPossible ? { pickupHint: '1' } : {}),
            playerHeader: JSON.stringify({
                id: player.id, display_name: player.display_name, nba_team: player.nba_team,
                position: player.position, eligible_positions: player.eligible_positions,
                injury_status: player.injury_status, nba_id: player.nba_id, birthdate: player.birthdate,
                years_exp: player.years_exp, career_regular_season_games: player.career_regular_season_games,
            }),
        },
    }
}

export type TradePlayerIdentity = {
    playerId: string
    name: string
    nbaId?: string | null
    team?: string | null
    positions?: readonly string[] | null
    injuryStatus?: string | null
    yearsExp?: number | null
    careerGames?: number | null
}

export function tradePlayerDetailRoute(player: TradePlayerIdentity) {
    return {
        pathname: '/player/[id]' as const,
        params: {
            id: player.playerId,
            playerHeader: JSON.stringify({
                id: player.playerId, display_name: player.name, nba_id: player.nbaId,
                nba_team: player.team, eligible_positions: player.positions ?? [],
                position: player.positions?.[0], injury_status: player.injuryStatus,
                years_exp: player.yearsExp, career_regular_season_games: player.careerGames,
            }),
        },
    }
}
