import { useEffect, useState } from 'react'
import { loadComparePlayer, type ComparePlayerData } from '@/lib/player-compare'
import { useSessionGeneration } from '@/hooks/use-session-generation'
import { useScope, type Scope } from '@/hooks/use-scope'

type ComparePlayerState = {
    data: ComparePlayerData | null
    loading: boolean
    error: Error | null
    retry: () => void
}

export function useComparePlayerData(
    playerId: string | null,
    leagueId: string | null,
    enabled: boolean,
): ComparePlayerState {
    const [attempt, setAttempt] = useState(0)
    const generation = useSessionGeneration()
    const scope = useScope(playerId, leagueId, enabled, attempt, generation)
    const [result, setResult] = useState<{ scope: Scope; data: ComparePlayerData | null; error: Error | null }>()
    useEffect(() => {
        if (!playerId || !leagueId || !enabled) return
        const ticket = scope.latest()
        loadComparePlayer(leagueId, playerId)
            .then(data => ticket.commit(() => setResult({ scope, data, error: null })))
            .catch((cause: unknown) => {
                const error = cause instanceof Error ? cause : new Error(String(cause))
                ticket.commit(() => setResult({ scope, data: null, error }))
            })
    }, [playerId, leagueId, enabled, scope])

    const current = result?.scope === scope ? result : null
    return {
        data: current?.data ?? null,
        error: current?.error ?? null,
        loading: Boolean(playerId && leagueId && enabled && !current),
        retry: () => setAttempt(value => value + 1),
    }
}
