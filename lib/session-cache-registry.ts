let owner: string | null | undefined
let generation = 0
type CacheTransition = 'reset' | 'renewal'
type ClearListener = (discardPending: boolean, transition: CacheTransition) => void
const clearListeners = new Set<ClearListener>()

export function sessionGeneration(): number {
    return generation
}

export function sessionOwner(): string | null | undefined {
    return owner
}

export function setSessionOwner(next: string | null, transition: CacheTransition = 'reset'): void {
    if (owner !== undefined && next !== owner) {
        generation += 1
        clearSessionCaches(false, transition)
    }
    owner = next
}

export function onSessionCachesCleared(listener: ClearListener): void {
    clearListeners.add(listener)
}

export function clearSessionCaches(discardPending = false, transition: CacheTransition = 'reset'): void {
    for (const listener of clearListeners) listener(discardPending, transition)
}
