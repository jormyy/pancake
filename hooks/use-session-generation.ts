import { useSyncExternalStore } from 'react'
import { onSessionCachesCleared, sessionGeneration, sessionOwner } from '@/lib/session-cache-registry'

// React Compiler sees no inputs to a bare sessionGeneration() in render and keeps the value read at mount.
// The registry has no unsubscribe, so one listener there serves every mounted reader.
const readers = new Set<() => void>()
onSessionCachesCleared(() => {
    for (const notify of readers) notify()
})

function subscribe(notify: () => void) {
    readers.add(notify)
    return () => { readers.delete(notify) }
}

export function useSessionGeneration(): number {
    return useSyncExternalStore(subscribe, sessionGeneration, sessionGeneration)
}

export function useSessionOwner() {
    // Listeners run before the registry stores the new owner, so the generation is what asks for the
    // render; the owner is then read during it.
    useSessionGeneration()
    return useSyncExternalStore(subscribe, sessionOwner, sessionOwner)
}
