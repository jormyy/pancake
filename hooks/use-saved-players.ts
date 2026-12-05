import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useScope } from '@/hooks/use-scope'
import { fetchSavedPlayerIds, normalizeSavedPlayerIds, readSavedPlayersCache, setPlayerSaved, writeSavedPlayersCache } from '@/lib/saved-players'

export type SavedPlayersState = {
    savedIds: Set<string>
    savedIdList: string[]
    loading: boolean
    error: string | null
    pendingIds: Set<string>
    toggleSave: (playerId: string) => Promise<void>
    refresh: () => Promise<void>
}

export function useSavedPlayers({
    accountId,
    leagueId,
    memberId,
    enabled = true,
    online = true,
}: {
    accountId?: string | null
    leagueId?: string | null
    memberId?: string | null
    enabled?: boolean
    online?: boolean
}): SavedPlayersState {
    const scope = useScope(accountId, leagueId, memberId)
    const [savedIdList, setSavedIdList] = useState<string[]>(() => readSavedPlayersCache(accountId, leagueId, memberId))
    const [loading, setLoading] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const [pendingIds, setPendingIds] = useState<Set<string>>(() => new Set())
    const savedRef = useRef<Set<string>>(new Set(savedIdList))
    const pendingRef = useRef<Set<string>>(new Set())

    useEffect(() => {
        const cached = readSavedPlayersCache(accountId, leagueId, memberId)
        savedRef.current = new Set(cached)
        pendingRef.current = new Set()
        setSavedIdList(cached)
        setPendingIds(new Set())
        setError(null)
    }, [accountId, leagueId, memberId])

    const refresh = useCallback(async () => {
        if (!accountId || !leagueId || !memberId || !enabled) return
        if (!online) return
        const ticket = scope.latest()
        setLoading(true)
        try {
            const ids = await fetchSavedPlayerIds(leagueId, memberId)
            ticket.commit(() => {
                savedRef.current = new Set(ids)
                setSavedIdList(ids)
                setError(null)
                writeSavedPlayersCache(accountId, leagueId, memberId, ids)
            })
        } catch (cause) {
            ticket.commit(() => {
                setError(cause instanceof Error ? cause.message : 'Could not load saved players.')
            })
        } finally {
            ticket.commit(() => {
                setLoading(false)
            })
        }
    }, [accountId, leagueId, memberId, enabled, online, scope])

    useEffect(() => {
        if (!enabled || !online || !accountId || !leagueId || !memberId) return
        void refresh()
    }, [enabled, online, accountId, leagueId, memberId, refresh])

    const toggleSave = useCallback(async (playerId: string) => {
        if (!accountId || !leagueId || !memberId) return
        if (pendingRef.current.has(playerId)) return
        if (!online) {
            setError('Reconnect to update saved players.')
            return
        }
        scope.supersede()
        const ticket = scope.ticket()
        const currentlySaved = savedRef.current.has(playerId)
        const nextSaved = !currentlySaved
        const nextSet = new Set(savedRef.current)
        if (nextSaved) nextSet.add(playerId)
        else nextSet.delete(playerId)
        const nextList = normalizeSavedPlayerIds(nextSet)

        savedRef.current = new Set(nextList)
        pendingRef.current.add(playerId)
        setSavedIdList(nextList)
        setPendingIds(new Set(pendingRef.current))
        setError(null)
        writeSavedPlayersCache(accountId, leagueId, memberId, nextList)

        try {
            await setPlayerSaved(leagueId, playerId, nextSaved)
        } catch (cause) {
            ticket.commit(() => {
                const reverted = new Set(savedRef.current)
                if (currentlySaved) reverted.add(playerId)
                else reverted.delete(playerId)
                const revertedList = normalizeSavedPlayerIds(reverted)
                savedRef.current = new Set(revertedList)
                setSavedIdList(revertedList)
                writeSavedPlayersCache(accountId, leagueId, memberId, revertedList)
                setError(cause instanceof Error ? cause.message : 'Could not update saved player.')
            })
        } finally {
            ticket.commit(() => {
                pendingRef.current.delete(playerId)
                setPendingIds(new Set(pendingRef.current))
            })
        }
    }, [accountId, leagueId, memberId, online, scope])

    const savedIds = useMemo(() => new Set(savedIdList), [savedIdList])

    return useMemo(() => ({
        savedIds,
        savedIdList,
        loading,
        error,
        pendingIds,
        toggleSave,
        refresh,
    }), [savedIds, savedIdList, loading, error, pendingIds, toggleSave, refresh])
}
