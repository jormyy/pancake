import { useEffect, useState } from 'react'
import { useScope } from '@/hooks/use-scope'
import { onSessionCachesCleared, sessionGeneration, sessionOwner } from '@/lib/session-cache-registry'

type PlayerField = 'jersey_number' | 'birthdate'

// One batched, session-cached reader per players column. Keys are "id:<uuid>" or "nba_id:<id>".
const readers = new Map<PlayerField, (key: string) => Promise<string | null>>()

function fieldReader(field: PlayerField) {
    const existing = readers.get(field)
    if (existing) return existing
    const cache = new Map<string, Promise<string | null>>()
    let pending = new Map<string, (value: string | null) => void>()
    onSessionCachesCleared(() => {
        cache.clear()
        for (const resolve of pending.values()) resolve(null)
        pending = new Map()
    })
    async function flush() {
        const { supabase } = await import('@/lib/supabase')
        const batch = pending
        pending = new Map()
        const generation = sessionGeneration()
        const ids = [...batch.keys()]
        for (const column of ['id', 'nba_id'] as const) {
            const matching = ids.filter(id => id.startsWith(`${column}:`))
            for (let offset = 0; offset < matching.length; offset += 100) {
                const group = matching.slice(offset, offset + 100)
                try {
                    const { data, error } = await supabase.from('players').select(`id,nba_id,${field}`).in(column, group.map(id => id.slice(column.length + 1)))
                    if (error) throw error
                    const rows = (data ?? []) as unknown as ({ id: string; nba_id: string | null } & Record<PlayerField, string | null>)[]
                    const values = new Map(rows.map(player => [`${column}:${player[column]}`, player[field]]))
                    for (const id of group) batch.get(id)?.(generation === sessionGeneration() ? values.get(id) ?? null : null)
                } catch {
                    for (const id of group) {
                        if (generation === sessionGeneration()) cache.delete(id)
                        batch.get(id)?.(null)
                    }
                }
            }
        }
    }
    const read = (key: string) => {
        const cached = cache.get(key)
        if (cached) return cached
        const request = new Promise<string | null>(resolve => {
            pending.set(key, resolve)
            if (pending.size === 1) queueMicrotask(() => { void flush() })
        })
        cache.set(key, request)
        return request
    }
    readers.set(field, read)
    return read
}

/** A player's column value: the supplied one when the caller has it (even null), else a batched lookup. */
export function usePlayerField(field: PlayerField, playerId?: string | null, nbaId?: string | null, supplied?: string | null) {
    const key = playerId ? `id:${playerId}` : nbaId ? `nba_id:${nbaId}` : null
    const generation = sessionGeneration()
    const [loaded, setLoaded] = useState<{ key: string; generation: number; value: string | null } | null>(null)
    const scope = useScope(key, supplied)
    useEffect(() => {
        if (!key || supplied !== undefined || !sessionOwner()) return
        const ticket = scope.latest()
        void fieldReader(field)(key).then(value => { ticket.commit(() => setLoaded({ key, generation, value })) })
    }, [field, key, supplied, generation, scope])
    if (supplied !== undefined) return supplied
    return loaded && loaded.key === key && loaded.generation === generation ? loaded.value : null
}
