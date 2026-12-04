import { usePlayerField } from '@/hooks/use-player-field'
import { playerAgeDecimal } from '@/lib/player-context'

/** Age to one decimal from the birthdate (fetched when not supplied), else the supplied whole age. */
export function usePlayerAge(playerId?: string | null, birthdate?: string | null, age?: number | null, nbaId?: string | null): { value: number; decimal: boolean } | null {
    // A supplied whole age stands in for the birthdate, so it needs no lookup.
    const value = usePlayerField('birthdate', playerId, nbaId, birthdate !== undefined ? birthdate : age != null ? null : undefined)
    const decimal = value ? playerAgeDecimal(value) : null
    return decimal != null ? { value: decimal, decimal: true } : age != null ? { value: age, decimal: false } : null
}
