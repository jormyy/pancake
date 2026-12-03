let owner: string | null | undefined
let generation = 0
const clearListeners = new Set<(discardPending: boolean) => void>()

export function sessionGeneration(): number {
    return generation
}

export function sessionOwner(): string | null | undefined {
    return owner
}

export function setSessionOwner(next: string | null): void {
    if (owner !== undefined && next !== owner) {
        generation += 1
        clearSessionCaches()
    }
    owner = next
}

export function onSessionCachesCleared(listener: (discardPending: boolean) => void): void {
    clearListeners.add(listener)
}

export function clearSessionCaches(discardPending = false): void {
    for (const listener of clearListeners) listener(discardPending)
}
