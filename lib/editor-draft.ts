import { onSessionCachesCleared } from '@/lib/session-cache-registry'

const PREFIX = 'pancake:editor-draft:'

export function readEditorDraft<T>(kind: string, owner: string, valid: (value: unknown) => value is T): T | null {
    try {
        const raw = globalThis.sessionStorage?.getItem(PREFIX + kind)
        if (!raw) return null
        const parsed = JSON.parse(raw)
        if (parsed.owner === owner && valid(parsed.value)) return parsed.value
        globalThis.sessionStorage.removeItem(PREFIX + kind)
    } catch {}
    return null
}

export function saveEditorDraft(kind: string, owner: string, value: unknown): boolean {
    try {
        if (!globalThis.sessionStorage) return false
        globalThis.sessionStorage.setItem(PREFIX + kind, JSON.stringify({ owner, value }))
        return true
    } catch { return false }
}

export function clearEditorDraft(kind: string, owner: string): void {
    try {
        const raw = globalThis.sessionStorage?.getItem(PREFIX + kind)
        if (raw && JSON.parse(raw).owner === owner) globalThis.sessionStorage.removeItem(PREFIX + kind)
    } catch {}
}

function draftAccount(kind: string, raw: string | null): string | undefined {
    try {
        const { owner } = JSON.parse(raw ?? 'null')
        if (typeof owner !== 'string') return
        if (kind.startsWith('lineup:')) return owner.split(':')[0]
        if (kind === 'claim') {
            const scope = JSON.parse(owner)
            if (Array.isArray(scope) && typeof scope[0] === 'string') return scope[0]
        }
    } catch {}
}

export function retainEditorDrafts(account?: string | null) {
    try {
        const storage = globalThis.sessionStorage
        if (!storage) return
        for (let index = storage.length - 1; index >= 0; index--) {
            const key = storage.key(index)
            if (!key?.startsWith(PREFIX)) continue
            const owner = account === undefined ? undefined : draftAccount(key.slice(PREFIX.length), storage.getItem(key))
            if (!owner || (account !== null && owner !== account)) storage.removeItem(key)
        }
    } catch {}
}

onSessionCachesCleared((_, transition) => {
    if (transition !== 'renewal') retainEditorDrafts()
})
