import { onSessionCachesCleared } from '@/lib/session-cache-registry'
import { supabase } from '@/lib/supabase'

const STORAGE_PREFIX = 'pancake-saved-players-v1:'
const memoryCache = new Map<string, string[]>()

function storageForSavedPlayers(): Storage | null {
    if (typeof window === 'undefined') return null
    try {
        return window.localStorage
    } catch {
        return null
    }
}

onSessionCachesCleared(() => {
    memoryCache.clear()
    const storage = storageForSavedPlayers()
    if (!storage) return
    try {
        for (let i = storage.length - 1; i >= 0; --i) {
            const key = storage.key(i)
            if (key?.startsWith(STORAGE_PREFIX)) storage.removeItem(key)
        }
    } catch {
    }
})

function cacheKey(accountId: string, leagueId: string, memberId: string): string {
    return `${STORAGE_PREFIX}${accountId}:${leagueId}:${memberId}`
}

export function normalizeSavedPlayerIds(playerIds: Iterable<string>): string[] {
    return Array.from(new Set(Array.from(playerIds).map((id) => id.trim()).filter(Boolean))).sort((a, b) => a.localeCompare(b))
}

export function readSavedPlayersCache(accountId?: string | null, leagueId?: string | null, memberId?: string | null): string[] {
    if (!accountId || !leagueId || !memberId) return []
    const key = cacheKey(accountId, leagueId, memberId)
    const storage = storageForSavedPlayers()
    if (storage) {
        try {
            const raw = storage.getItem(key)
            if (raw) {
                const parsed = JSON.parse(raw)
                if (Array.isArray(parsed)) {
                    const normalized = normalizeSavedPlayerIds(parsed.filter((item): item is string => typeof item === 'string'))
                    memoryCache.set(key, normalized)
                    return normalized
                }
            }
        } catch {
        }
    }
    return memoryCache.get(key) ?? []
}

export function writeSavedPlayersCache(accountId: string | null | undefined, leagueId: string | null | undefined, memberId: string | null | undefined, playerIds: Iterable<string>): void {
    if (!accountId || !leagueId || !memberId) return
    const key = cacheKey(accountId, leagueId, memberId)
    const normalized = normalizeSavedPlayerIds(playerIds)
    memoryCache.set(key, normalized)
    const storage = storageForSavedPlayers()
    if (!storage) return
    try {
        storage.setItem(key, JSON.stringify(normalized))
    } catch {
    }
}

export async function fetchSavedPlayerIds(leagueId: string, memberId: string): Promise<string[]> {
    if (typeof supabase?.from !== 'function') throw new Error('Saved players service is unavailable.')
    const { data, error } = await supabase
        .from('player_watches')
        .select('player_id')
        .eq('league_id', leagueId)
        .eq('member_id', memberId)
        .order('created_at', { ascending: false })
        .limit(500)
    if (error || !Array.isArray(data)) throw new Error(error?.message || 'Could not load saved players.')
    return normalizeSavedPlayerIds(data.map((row) => row.player_id))
}

export async function setPlayerSaved(leagueId: string, playerId: string, saved: boolean): Promise<boolean> {
    if (typeof supabase?.rpc !== 'function') throw new Error('Saved players service is unavailable.')
    const { data, error } = await supabase.rpc('notif_set_player_watch_atomic', {
        p_league_id: leagueId,
        p_player_id: playerId,
        p_enabled: saved,
    })
    if (error || typeof data !== 'boolean') throw new Error(error?.message || 'Could not update saved player.')
    return data
}
