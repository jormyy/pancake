import { usePlayerField } from '@/hooks/use-player-field'

export function useJerseyNumber(playerId?: string | null, nbaId?: string | null, jerseyNumber?: string | null) {
    return usePlayerField('jersey_number', playerId, nbaId, jerseyNumber)
}
