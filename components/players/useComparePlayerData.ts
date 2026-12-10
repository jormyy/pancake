import { useEffect, useState } from 'react'
import { loadComparePlayer, type ComparePlayerData } from '@/lib/player-compare'
import { useScope } from '@/hooks/use-scope'

type ComparePlayerState = {
    data: ComparePlayerData | null
    loading: boolean
    error: Error | null
    retry: () => void
}

export function useComparePlayerData(playerId: string | null, enabled: boolean): ComparePlayerState {
    const [attempt, setAttempt] = useState(0)
    const [state, setState] = useState<{ data: ComparePlayerData | null; loading: boolean; error: Error | null }>({
        data: null,
        loading: false,
        error: null,
    })
    const scope = useScope(playerId, enabled, attempt)

    useEffect(() => {
        if (!playerId || !enabled) {
            setState({ data: null, loading: false, error: null })
            return
        }
        const ticket = scope.latest()
        setState({ data: null, loading: true, error: null })
        loadComparePlayer(playerId)
            .then((data) => {
                ticket.commit(() => setState({ data, loading: false, error: null }))
            })
            .catch((error: unknown) => {
                ticket.commit(() => {
                    setState({
                        data: null,
                        loading: false,
                        error: error instanceof Error ? error : new Error(String(error)),
                    })
                })
            })
    }, [playerId, enabled, scope])

    return { ...state, retry: () => setAttempt((value) => value + 1) }
}
