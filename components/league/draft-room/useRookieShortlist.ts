import { useLayoutEffect, useRef, useState } from 'react'
import type { RookieProspect } from '@/lib/rookieDraft'
import { sessionGeneration, sessionOwner } from '@/lib/session-cache-registry'

export type RookieOwner = { accountId: string; memberId: string; leagueId: string; seasonId: string; draftId?: string }
type Edit = 'add' | 'remove' | 'up' | 'down'
type Lists = Record<string, string[]>
type List = {
    key: string
    slot: string
    raw: string | null
    lists: Lists
    ids: string[]
    problem?: 'read' | 'save' | 'changed'
}

function read(key: string, slot: string): List {
    const blank = { key, slot, raw: null, lists: {}, ids: [] }
    if (!key) return blank
    try {
        const raw = window.localStorage.getItem(key)
        if (raw === null) return blank
        const lists: Lists = JSON.parse(raw)
        if (!lists || typeof lists !== 'object' || Array.isArray(lists)
            || Object.values(lists).some(ids => !Array.isArray(ids) || ids.some(id => typeof id !== 'string' || !id)
                || new Set(ids).size !== ids.length)) return { ...blank, problem: 'read' }
        return { key, raw, lists, slot, ids: lists[slot] ?? [] }
    } catch {
        return { ...blank, problem: 'read' }
    }
}

function save(list: List, ids: string[]): List {
    // Consume preparation and store the first real room in one storage operation, even at quota.
    const lists = { ...list.lists, [list.slot]: ids }
    if (list.slot !== 'prep') delete lists.prep
    const raw = JSON.stringify(lists)
    try {
        if (window.localStorage.getItem(list.key) !== list.raw) return { ...list, problem: 'changed' }
        window.localStorage.setItem(list.key, raw)
        return { ...list, raw, lists, ids, problem: undefined }
    } catch {
        return { ...list, ids, problem: 'save' }
    }
}

export function completeProspects(pool: RookieProspect[] | undefined, count?: number): pool is RookieProspect[] {
    return Array.isArray(pool) && (count === undefined || count === pool.length)
        && pool.every(player => player?.id && player.display_name) && new Set(pool.map(player => player.id)).size === pool.length
}

export function filterProspects(players: RookieProspect[], query: string) {
    const needle = query.trim().toLowerCase()
    return needle ? players.filter(player => [player.display_name, player.nba_team, player.position]
        .some(value => value?.toLowerCase().includes(needle))) : players
}

export function useRookieShortlist(owner: RookieOwner | null, pool: RookieProspect[], ready: boolean, canAct: () => boolean) {
    const generation = sessionGeneration()
    // The pancake: namespace is evicted with short-lived screen caches and cleared on sign-out.
    const key = owner && sessionOwner() === owner.accountId
        ? `pancake-rookies:v1:${JSON.stringify([owner.accountId, owner.memberId, owner.leagueId, owner.seasonId])}` : ''
    const slot = owner?.draftId ?? 'prep'
    const [list, setList] = useState(() => read(key, slot))
    const current = useRef(list)
    current.current = list
    const [announcement, announce] = useState('')
    const owns = list.key === key && list.slot === slot
    if (!owns) {
        setList(read(key, slot))
        announce('')
    }
    const commit = (next: List) => { current.current = next; setList(next) }
    const snapshot = useRef(pool)
    snapshot.current = pool
    const active = () => owns && ready && current.current === list && snapshot.current === pool
        && generation === sessionGeneration() && canAct()
    useLayoutEffect(() => {
        if (key && owns && slot !== 'prep' && !list.lists[slot] && list.lists.prep && !list.problem && ready && canAct() && current.current === list) {
            commit(save(list, list.lists.prep))
        }
    }, [key, owns, slot, list, ready, canAct])
    if (!key || !owns) return null

    const available = new Map(pool.map(player => [player.id, player]))
    const visible = list.ids.flatMap(id => available.get(id) ?? [])
    const readable = list.problem !== 'read' && list.problem !== 'changed'
    function edit(id: string, action: Edit) {
        const player = available.get(id)
        if (!active() || !readable || !player) return false
        const ids = [...list.ids]
        const index = ids.indexOf(id)
        let position = visible.findIndex(p => p.id === id)
        let count = visible.length
        if (action === 'add') {
            if (index !== -1) return false
            ids.push(id)
            position = count++
        } else if (index === -1) return false
        else if (action === 'remove') {
            ids.splice(index, 1)
            count--
        } else {
            position += action === 'up' ? -1 : 1
            const other = visible[position]
            if (!other) return false
            const neighbor = ids.indexOf(other.id)
            ;[ids[index], ids[neighbor]] = [ids[neighbor], ids[index]]
        }
        commit(save(list, ids))
        announce(action === 'remove' ? `${player.display_name} removed. ${count} available.`
            : `${player.display_name} ${action === 'add' ? 'added' : 'moved'} to ${position + 1} of ${count}.`)
        return true
    }
    return {
        ids: list.ids, visible, ready, readable, announcement, edit, problem: list.problem,
        retry: () => {
            if (active()) commit(list.problem === 'save' ? save(list, list.ids) : read(key, slot))
        },
    }
}
export type Shortlist = NonNullable<ReturnType<typeof useRookieShortlist>>
