import { useRef, useState } from 'react'
import type { FactTicket } from '@/lib/decision'

/**
 * What a person confirms. What a screen shows, has open or is still loading is not a fact,
 * so it has no name here and cannot stop what was confirmed.
 */
export type Fact = 'member' | 'league' | 'season' | 'role' | 'offerRole' | 'limits' | 'timezone'
    | `${'roster' | 'trade' | 'claim' | 'player' | 'draft'}:${string}`

export type Facts = {
    /** Holds the team, and each fact named, to what it is now. */
    readonly ticket: (...also: Fact[]) => FactTicket
}

/** A value of null, undefined or '' is not known yet, which is not a change. Leave a fact out until all of it is known. */
export function useFacts(facts: Partial<Record<Fact, unknown>>): Facts {
    const seen = useRef(new Map<string, { value: string; changes: number }>())
    for (const [fact, known] of Object.entries(facts)) {
        if (known === null || known === undefined || known === '') continue
        const value = JSON.stringify(known)
        const last = seen.current.get(fact)
        if (last?.value !== value) seen.current.set(fact, { value, changes: last ? last.changes + 1 : 0 })
    }
    const [tracker] = useState((): Facts => ({
        ticket: (...also) => {
            const changes = (fact: Fact) => seen.current.get(fact)?.changes ?? 0
            const held = (['member', 'league', ...also] as const).map(fact => [fact, changes(fact)] as const)
            return { same: () => held.every(([fact, count]) => changes(fact) === count) }
        },
    }))
    return tracker
}
