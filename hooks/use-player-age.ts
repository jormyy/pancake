import { usePlayerField } from '@/hooks/use-player-field'
import { playerAgeDecimal } from '@/lib/player-context'

export function usePlayerAge(playerId?: string | null, birthdate?: string | null, age?: number | null, nbaId?: string | null): { value: number; decimal: boolean } | null {
    const value = usePlayerField('birthdate', playerId, nbaId, birthdate !== undefined ? birthdate : age != null ? null : undefined)
    const decimal = value ? playerAgeDecimal(value) : null
    return decimal != null ? { value: decimal, decimal: true } : age != null ? { value: age, decimal: false } : null
}
