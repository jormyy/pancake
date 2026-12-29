import { useContext, useLayoutEffect, useState } from 'react'
import { TabEntryContext } from '@/contexts/kept-tab'
import { onSessionCachesCleared } from '@/lib/session-cache-registry'

export type StandingsSortKey = 'wins' | 'pf' | 'maxPf' | 'pa'
export type StandingsVisit = {
    sortBy: StandingsSortKey
    sortDir: 'asc' | 'desc'
    offset: number
    roster?: string
}

// A roster or draft room unmounts League. Only a pop to the same history entry may resume that visit.
let last: { owner: string; entry: string; visit: StandingsVisit } | undefined
onSessionCachesCleared(() => { last = undefined })

export function useStandingsVisit(owner: string) {
    const entry = useContext(TabEntryContext)
    const [visit] = useState<StandingsVisit>(() => entry && last?.owner === owner && last.entry === entry
        ? last.visit
        : { sortBy: 'wins', sortDir: 'desc', offset: 0 })
    // Section changes replace the address (and entry key) without starting a new visit.
    useLayoutEffect(() => { last = { owner, entry, visit } }, [owner, entry, visit])
    return visit
}
