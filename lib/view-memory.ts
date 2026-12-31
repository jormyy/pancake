import { useEffect, useState, type Dispatch, type SetStateAction } from 'react'
import { onSessionCachesCleared, sessionGeneration } from '@/lib/session-cache-registry'

// Pages outside the main tabs unmount every tab, so state that must outlive a visit to one lives here.
const values = new Map<string, unknown>()
onSessionCachesCleared(() => values.clear())

/** useState that survives unmounting for the rest of the session. Without a scope it is plain useState. */
export function useRememberedState<T>(scope: string | undefined, field: string, initial: T): [T, Dispatch<SetStateAction<T>>] {
    const key = scope === undefined ? null : `${sessionGeneration()}:${scope}:${field}`
    const read = () => key !== null && values.has(key) ? values.get(key) as T : initial
    const [owner, setOwner] = useState(key)
    const [stored, setValue] = useState<T>(read)
    // A mounted tab can change membership. Its first render can already start a read.
    const value = owner === key ? stored : read()
    if (owner !== key) {
        setOwner(key)
        setValue(() => value)
    }
    useEffect(() => { if (key !== null) values.set(key, value) }, [key, value])
    return [value, setValue]
}
