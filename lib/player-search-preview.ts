import type { PlayersView } from '@/lib/cache/view-types'
import type { WeekDay } from '@/lib/lineup'
import type { PlayerAvailabilityFilter, PlayerPlayingFilter, PlayerSearchHealthFilter } from '@/lib/player-search-state'

export type SearchView = PlayersView & { weekDays: WeekDay[] }

type Criteria = {
    query: string
    position: string
    teams: string[]
    playing: PlayerPlayingFilter
    availability: PlayerAvailabilityFilter
    health: PlayerSearchHealthFilter
    rookiesOnly: boolean
    draftAgeBefore: number | null
    includePlayerIds?: string[]
}

const injuries = {
    gtd: ['GTD', 'DTD', 'Questionable', 'Game Time Decision'],
    out: ['Out', 'OUT', 'O'],
    ir: ['IR', 'IR-LTI'],
}

// This is a projection of one known page window, never a complete answer or a source of write authority.
export function previewPlayers(view: SearchView, filters: Criteria) {
    const ids = filters.includePlayerIds && new Set(filters.includePlayerIds)
    const tokens = filters.query.toLowerCase().split(/\s+/)
    const { position, health, playing, availability, draftAgeBefore } = filters
    const positions = position === 'G' ? ['PG', 'SG'] : position === 'F' ? ['SF', 'PF'] : [position]
    const today = view.weekDays?.find(day => day.date === view.context.today)
    return view.players.filter(player => {
        if (ids && !ids.has(player.id)) return false
        if (filters.query) {
            const text = `${player.display_name} ${player.nba_team ?? ''} ${player.position ?? ''}`.toLowerCase()
            if (!tokens.every(token => text.includes(token))) return false
        }
        if (position !== 'ALL' && !player.eligible_positions?.some(pos => positions.includes(pos))) return false
        if (filters.teams.length && !filters.teams.includes(player.nba_team ?? '')) return false
        if (filters.rookiesOnly && player.years_exp !== 0) return false
        if (draftAgeBefore !== null && (!player.draft_age || player.draft_age.years >= draftAgeBefore)) return false
        if (health === 'healthy' && player.injury_status != null) return false
        if (health !== 'healthy' && health !== 'all' && !injuries[health].includes(player.injury_status ?? '')) return false
        if (playing !== 'all' && (!today || today.playingTeams.includes(player.nba_team ?? '') !== (playing === 'today'))) return false
        const owner = view.ownedMap[player.id]
        switch (availability) {
            case 'mine': return owner?.memberId === view.context.memberId
            case 'rostered': return Boolean(owner)
            case 'waivers': return view.waiverIds.includes(player.id)
            case 'free_agents': return !owner && !view.waiverIds.includes(player.id)
            case 'all': return true
        }
    })
}
