import { createRequestId, requestId } from '@/lib/api-client'
import { sessionOwner, onSessionCachesCleared, sessionGeneration } from '@/lib/session-cache-registry'
import { onLifecycle } from '@/lib/lifecycle'
import { errorCode, isRefusal } from '@/lib/shared/errors'

/** What a waiting action changes, in the words of `lib/sending`, so that no screen offers the same change again. */
export type WaitingChange = { lock: string; target: string; action: string; place?: boolean }
export type QueuedMutation = { change?: WaitingChange; transport?: 'api' | 'rpc'; id: string; accountId: string; leagueId: string | null; memberId?: string; rowIds: string[]; path: string; body: string; status: 'pending' | 'failed'; error: string | null; permanent?: boolean; createdAt: number; order?: number }
export type MutationInput = Pick<QueuedMutation, 'accountId' | 'leagueId' | 'memberId' | 'rowIds' | 'path' | 'body' | 'transport'>
type FailureFact = { error: string; permanent?: boolean }
type LegacySnapshot = { kind: 'available'; jobs: QueuedMutation[] } | { kind: 'unavailable' }
type DiskSnapshot = { kind: 'available' | 'unavailable'; legacy: LegacySnapshot; entries: Map<string, QueuedMutation>; missing: Set<string> }
type Sender = (mutation: QueuedMutation, beforeDispatch: () => void) => Promise<unknown>
const key = 'pancake:offline-mutations:v1'
const mutationKeyPrefix = 'pancake:offline-mutation'
const completionPrefix = 'pancake:offline-mutation-done:v1:'
const entryPrefix = 'pancake:offline-mutation:v1:'
const failurePrefix = 'pancake:offline-mutation-failure:v1:'
const retryPrefix = 'pancake:offline-mutation-retry:v1:'

function forEachMutationKey(storage: Storage, visit: (name: string) => void): void {
    const keys = Object.keys(storage)
    for (let i = 0; i < keys.length; i++) {
        const name = keys[i]
        if (name && name.startsWith(mutationKeyPrefix)) visit(name)
    }
}
const failures = new Map<string, Map<string, FailureFact>>()
const acknowledged = new Map<string, Set<string>>()
let fallbackFactSequence = 0
let highestOrder = 0
let discardVersion = 0
let cleaning = false
const completedJobs = new Map<string, number>()
const savedInputs = new Set<string>()
const unsavedCompletions = new Map<string, string>()
const completionMaxAge = 7 * 24 * 60 * 60 * 1000
let jobs: QueuedMutation[] | undefined
let notifiedJobs: QueuedMutation[] | undefined
const senders = new Map<string, Sender>()
const sending = new Map<string, Promise<void>>()
const unsaved = new Map<string, QueuedMutation | null>()
const jobKey = (job: Pick<QueuedMutation, 'id' | 'accountId'>) => `${job.accountId}:${job.id}`
const rememberCompleted = (id: string) => { if (!completedJobs.has(id)) completedJobs.set(id, Date.now()) }
type Lane = 'alerts' | 'actions'
const replays = new Map<Lane, { generation: number; promise: Promise<void> }>()
export class SessionReadUnavailable extends Error {}

let held = false
let authorization = 0

export function isMutationReplayHeld(): boolean { return held }

// Losing a read is not a change of account. Only an unfinished authorization needs to start over.
export function holdMutationReplay(next: boolean): void {
    if (held === next) return
    held = next
    if (held) authorization++
    else void replayMutations()
}

const expected = new Map<string, { change: WaitingChange; queued: () => void }>()

/** Files `change` with the request `id` if that has to wait in the queue, and says when it does. */
export function expectRequest(id: string, change: WaitingChange, queued: () => void): () => void {
    expected.set(id, { change, queued })
    return () => { expected.delete(id) }
}

const listeners = new Set<() => void>()
const waiters = new Map<string, { promise: Promise<unknown>; resolve: (value: unknown) => void; reject: (error: Error) => void }>()

function saveCompletions(): boolean {
    if (typeof window === 'undefined') return true
    for (const [id, timestamp] of unsavedCompletions) {
        try { window.localStorage.setItem(completionPrefix + id, timestamp) }
        catch (error) { console.error('Could not record action completion.', error); return false }
        unsavedCompletions.delete(id)
    }
    return true
}

function completionState(id: string): 'completed' | 'unproven' | 'unavailable' {
    saveCompletions()
    if (completedJobs.has(id)) return 'completed'
    try {
        const raw = typeof window !== 'undefined' ? window.localStorage.getItem(completionPrefix + id) : null
        if (raw === null) {
            if (typeof window === 'undefined' || !savedInputs.has(id) || window.localStorage.getItem(entryPrefix + id) !== null) return 'unproven'
            rememberCompleted(id)
            return 'completed'
        }
        const timestamp = Number(raw)
        if (!Number.isFinite(timestamp) || timestamp <= 0) return 'unavailable'
        rememberCompleted(id)
        return 'completed'
    } catch { return 'unavailable' }
}

function isCompleted(id: string): boolean {
    return completionState(id) === 'completed'
}

function rejectCompleted(job: QueuedMutation): void {
    waiters.get(job.id)?.reject(new Error('This action completed in another tab. Refresh to see the result.'))
    waiters.delete(job.id)
}

function isQueuedMutation(job: unknown): job is QueuedMutation {
    if (!job || typeof job !== 'object') return false
    const value = job as QueuedMutation
    return typeof value.id === 'string' && typeof value.accountId === 'string' && typeof value.path === 'string' && typeof value.body === 'string' && Array.isArray(value.rowIds) && ['pending', 'failed'].includes(value.status) && (value.permanent === undefined || typeof value.permanent === 'boolean') && (value.order === undefined || Number.isSafeInteger(value.order) && value.order >= 0)
}

function rejectionStatus(cause: unknown): number | undefined {
    if (!cause || typeof cause !== 'object') return undefined
    const status = (cause as { status?: unknown }).status
    return typeof status === 'number' && Number.isInteger(status) ? status : undefined
}

function isPermanentRejection(cause: unknown): boolean {
    const status = rejectionStatus(cause)
    // A new sign-in can turn a 401 into a yes.
    return status !== undefined && status !== 401 && isRefusal(status, errorCode(cause))
}

function partitionKey(leagueId: string | null | undefined): string {
    return leagueId ?? ''
}

// Alert choices change no league, roster or draft, so they keep their own order and never hold back another action.
// Read from the request itself, so choices saved before a reload or by an earlier version count too.
export function isAlertSave({ path, body }: Pick<QueuedMutation, 'path' | 'body'>): boolean {
    return path === '/rest/v1/rpc/save_client_settings_atomic' && body.includes('"p_kind":"notification')
}

function jobLane(job: QueuedMutation): Lane {
    return isAlertSave(job) ? 'alerts' : 'actions'
}

function jobPartition(job: QueuedMutation): string {
    return isAlertSave(job) ? 'alerts' : partitionKey(job.leagueId)
}

function isBlockingMutation(job: Pick<QueuedMutation, 'status' | 'permanent'>): boolean {
    return job.status === 'pending' || (job.status === 'failed' && !job.permanent)
}

function nextRunnableMutation(
    allJobs: readonly QueuedMutation[],
    lane: Lane,
    owner = sessionOwner(),
    availableSenders?: ReadonlyMap<string, Sender>,
): QueuedMutation | undefined {
    const blockedPartitions = new Set<string>()
    // Older waiver writes lack a league ID but include the league-specific membership ID in their rows.
    const unscopedRows = new Set<string>()
    for (const job of allJobs) {
        if (job.accountId !== owner || jobLane(job) !== lane || !isBlockingMutation(job)) continue
        const partition = jobPartition(job)
        if (job.status === 'pending' && !blockedPartitions.has(partition)
            && !(job.memberId && unscopedRows.has(job.memberId))
            && (!availableSenders || availableSenders.has(job.transport ?? 'api'))) return job
        blockedPartitions.add(partition)
        if (!job.leagueId) for (const id of job.rowIds) unscopedRows.add(id)
    }
    return undefined
}

function withOrder(job: QueuedMutation, fallback: number): QueuedMutation {
    const order = job.order ?? (Number.isFinite(fallback) ? Math.max(0, fallback) : 0)
    highestOrder = Math.max(highestOrder, order)
    return job.order === order ? job : { ...job, order }
}

function factId(): string {
    try { return createRequestId() }
    catch { return `${Date.now()}:${++fallbackFactSequence}:${Math.random()}` }
}

function observeFailure(id: string, failureId: string, error: string, permanent = false): void {
    if (!failures.has(id)) failures.set(id, new Map())
    failures.get(id)!.set(failureId, permanent ? { error, permanent: true } : { error })
}

function acknowledge(id: string, ids: string[]): void {
    if (!acknowledged.has(id)) acknowledged.set(id, new Set())
    for (const failureId of ids) acknowledged.get(id)!.add(failureId)
}

function legacySnapshot(): LegacySnapshot {
    let raw: string | null
    try { raw = typeof window !== 'undefined' ? window.localStorage.getItem(key) : null }
    catch { return { kind: 'unavailable' } }
    try {
        const saved: unknown = JSON.parse(raw ?? '[]')
        let order = 0
        const legacy = Array.isArray(saved) ? saved.filter(isQueuedMutation).map(job => {
            const ordered = withOrder(job, order + 1)
            order = Math.max(order, ordered.order!)
            return ordered
        }) : []
        return { kind: 'available', jobs: legacy }
    } catch { return { kind: 'available', jobs: [] } }
}

// The legacy list can re-create individual entries. Filter both before replay can see a new owner.
export function retainOwnedMutations(account: string | null): void {
    const matches = (owner: string) => Boolean(owner) && (account === null || owner === account)
    for (const id of unsaved.keys()) if (!matches(id.split(':')[0])) unsaved.delete(id)
    try {
        const storage = window.localStorage
        forEachMutationKey(storage, name => {
            const raw = storage.getItem(name)
            if (raw === null) return
            if (name === key || name.startsWith(entryPrefix)) {
                let value: unknown
                try { value = JSON.parse(raw) } catch {}
                if (name === key && Array.isArray(value)) {
                    const retained = value.filter(job => isQueuedMutation(job) && matches(job.accountId))
                    if (retained.length === value.length) return
                    if (retained.length) return storage.setItem(key, JSON.stringify(retained))
                } else if (isQueuedMutation(value) && matches(value.accountId) && name === entryPrefix + jobKey(value)) return
            } else {
                const prefix = [completionPrefix, failurePrefix, retryPrefix].find(value => name.startsWith(value))
                if (prefix && matches(name.slice(prefix.length).split(':')[0])) return
            }
            storage.removeItem(name)
        })
    } catch {}
}

function diskSnapshot(): DiskSnapshot {
    saveCompletions()
    const legacy = legacySnapshot()
    const snapshot: DiskSnapshot = { kind: legacy.kind, legacy, entries: new Map(), missing: new Set() }
    if (typeof window === 'undefined') return snapshot
    let storage: typeof window.localStorage
    try { storage = window.localStorage } catch { snapshot.kind = 'unavailable'; return snapshot }
    const corruptEntries = new Set<string>()
    const diskFailures = new Map<string, Map<string, FailureFact>>()
    const diskAcknowledged = new Map<string, Set<string>>()
    const loadEntry = (name: string) => {
        const raw = storage.getItem(name)
        const id = name.slice(entryPrefix.length)
        let value: unknown
        try { value = JSON.parse(raw ?? 'null') } catch {}
        if (isQueuedMutation(value) && name === entryPrefix + jobKey(value)) {
            const legacyOrder = legacy.kind === 'available' ? legacy.jobs.find(job => jobKey(job) === id)?.order : undefined
            savedInputs.add(id)
            snapshot.entries.set(id, withOrder(value, legacyOrder ?? value.createdAt))
            snapshot.missing.delete(id)
            corruptEntries.delete(id)
            return
        }
        snapshot.missing.add(id)
        if (raw !== null) corruptEntries.add(id)
        const legacyJob = legacy.kind === 'available' ? legacy.jobs.find(job => jobKey(job) === id) : undefined
        const imported = legacyJob && (unsaved.get(id) ?? legacyJob)
        if (imported && completionState(id) === 'unproven') {
            for (const [pendingId, pending] of unsaved) if (pending?.status === 'failed' && savedInputs.has(pendingId) && completionState(pendingId) === 'unproven') saveInput(storage, pendingId, pending, false)
            if (imported.status === 'failed' && !failures.has(id)) observeFailure(id, 'legacy', imported.error ?? 'Could not send this action.', imported.permanent === true)
            saveInput(storage, id, imported, false)
            snapshot.entries.set(id, imported)
            snapshot.missing.delete(id)
            corruptEntries.delete(id)
        }
    }
    try {
        forEachMutationKey(storage, name => {
            const isEntry = name.startsWith(entryPrefix)
            const isFailure = !isEntry && name.startsWith(failurePrefix)
            const isRetry = !isEntry && !isFailure && name.startsWith(retryPrefix)
            if (!isEntry && !isFailure && !isRetry) return
            try {
                if (isEntry) { loadEntry(name); return }
                const raw = storage.getItem(name)
                if (raw === null) return
                try {
                    const value = JSON.parse(raw ?? 'null')
                    if (isFailure && value && typeof value.id === 'string' && typeof value.failureId === 'string' && typeof value.error === 'string' && (value.permanent === undefined || typeof value.permanent === 'boolean') && name === failurePrefix + value.id + ':' + value.failureId) {
                        if (!diskFailures.has(value.id)) diskFailures.set(value.id, new Map())
                        const fact: FailureFact = value.permanent ? { error: value.error, permanent: true } : { error: value.error }
                        diskFailures.get(value.id)!.set(value.failureId, fact)
                        observeFailure(value.id, value.failureId, fact.error, fact.permanent === true)
                    }
                    else if (isRetry && value && typeof value.id === 'string' && Array.isArray(value.failures) && value.failures.every((id: unknown) => typeof id === 'string') && name.startsWith(retryPrefix + value.id + ':')) {
                        if (!diskAcknowledged.has(value.id)) diskAcknowledged.set(value.id, new Set())
                        for (const failureId of value.failures) diskAcknowledged.get(value.id)!.add(failureId)
                        acknowledge(value.id, value.failures)
                    }
                    else snapshot.kind = 'unavailable'
                } catch { snapshot.kind = 'unavailable' }
            } catch { snapshot.kind = 'unavailable' }
        })
    } catch { snapshot.kind = 'unavailable' }
    const knownIds = new Set<string>()
    if (legacy.kind === 'available') for (let i = 0; i < legacy.jobs.length; i++) knownIds.add(jobKey(legacy.jobs[i]))
    if (jobs) for (let i = 0; i < jobs.length; i++) knownIds.add(jobKey(jobs[i]))
    for (const job of unsaved.values()) if (job !== null) knownIds.add(jobKey(job))
    for (const id of knownIds) if (!snapshot.entries.has(id)) {
        try { loadEntry(entryPrefix + id) } catch { snapshot.kind = 'unavailable' }
    }
    for (const id of corruptEntries) if (legacy.kind !== 'available' || !legacy.jobs.some(job => jobKey(job) === id)) snapshot.kind = 'unavailable'
    for (const id of snapshot.entries.keys()) knownIds.add(id)
    for (const id of unsaved.keys()) knownIds.add(id)
    for (const id of knownIds) if (completionState(id) === 'unavailable') snapshot.kind = 'unavailable'
    if (snapshot.kind === 'available') {
        for (const id of failures.keys()) if (!unsaved.get(id)) failures.delete(id)
        for (const [id, observed] of diskFailures) for (const [failureId, fact] of observed) observeFailure(id, failureId, fact.error, fact.permanent === true)
        acknowledged.clear()
        for (const [id, ids] of diskAcknowledged) acknowledge(id, [...ids])
    }
    return snapshot
}

function beforeSend(job: QueuedMutation): QueuedMutation | 'completed' | 'unavailable' | 'restart' {
    const id = jobKey(job)
    try {
        const storage = typeof window === 'undefined' ? undefined : window.localStorage
        const entryKey = entryPrefix + id
        const doneKey = completionPrefix + id
        const failIdPrefix = failurePrefix + id + ':'
        const retryIdPrefix = retryPrefix + id + ':'
        const revision = () => {
            if (!storage) return undefined
            const proof = storage.getItem(doneKey)
            if (Number.isFinite(Number(proof)) && Number(proof) > 0) rememberCompleted(id)
            const factNames: string[] = []
            const allNames: string[] = []
            forEachMutationKey(storage, name => {
                if (name.startsWith(failIdPrefix) || name.startsWith(retryIdPrefix)) {
                    factNames.push(name)
                    allNames.push(name)
                } else if (name === entryKey || name === doneKey) {
                    allNames.push(name)
                }
            })
            factNames.sort()
            allNames.sort()
            const facts = factNames.map(name => [name, storage.getItem(name)])
            return JSON.stringify([storage.getItem(key), storage.getItem(entryKey), proof, facts, allNames])
        }
        for (let attempt = 0; attempt < 3; attempt++) {
            const before = revision()
            const snapshot = diskSnapshot()
            if (before !== revision()) continue
            const currentJobs = read(snapshot)
            if (completedJobs.has(id) || unsaved.get(id) === null) return 'completed'
            const currentJob = currentJobs.find(item => jobKey(item) === id)
            if (currentJob?.status === 'failed') return currentJob
            if (snapshot.kind === 'unavailable') return 'unavailable'
            const selected = nextRunnableMutation(currentJobs, jobLane(job), sessionOwner(), senders)
            if (selected?.id !== job.id) return 'restart'
            if (selected.status === 'pending' && storage && !snapshot.entries.has(id)) return 'unavailable'
            return selected
        }
    } catch {}
    return completedJobs.has(id) || unsaved.get(id) === null ? 'completed' : job.status === 'failed' ? job : 'unavailable'
}

function hasLiveJob(id: string): boolean {
    const legacy = legacySnapshot()
    return legacy.kind === 'unavailable' || [...jobs ?? [], ...legacy.jobs, ...[...unsaved.values()].filter((job): job is QueuedMutation => job !== null)].some(job => jobKey(job) === id)
}

function removeFacts(storage: Storage, id: string): void {
    try {
        const failIdPrefix = failurePrefix + id + ':'
        const retryIdPrefix = retryPrefix + id + ':'
        const matched: string[] = []
        forEachMutationKey(storage, name => {
            if (name.startsWith(failIdPrefix) || name.startsWith(retryIdPrefix)) matched.push(name)
        })
        for (let i = 0; i < matched.length; i++) {
            try { storage.removeItem(matched[i]) } catch {}
        }
    } catch {}
    failures.delete(id)
    acknowledged.delete(id)
}

function compactFacts(id: string, replacement?: { kind: 'retry'; name: string; failures: string[] } | { kind: 'failure'; failureId: string }): void {
    if (typeof window === 'undefined') return
    try {
        const storage = window.localStorage
        const failIdPrefix = failurePrefix + id + ':'
        const retryIdPrefix = retryPrefix + id + ':'
        const records: { name: string; raw: string | null; value: { id: string; failureId?: string; error?: string; failures?: unknown[] } }[] = []
        forEachMutationKey(storage, name => {
            if (!name.startsWith(failIdPrefix) && !name.startsWith(retryIdPrefix)) return
            const raw = storage.getItem(name)
            try {
                const value = JSON.parse(raw ?? 'null')
                if (value?.id === id) records.push({ name, raw, value })
            } catch {}
        })
        const retries = records.filter(record => record.name.startsWith(retryPrefix) && Array.isArray(record.value.failures) && record.value.failures.every((id: unknown) => typeof id === 'string'))
        const covered = new Set<string>(retries.flatMap(record => record.value.failures as string[]))
        const retry = replacement?.kind === 'retry' ? replacement : undefined
        const rejected = replacement?.kind === 'failure' && !covered.has(replacement.failureId) && storage.getItem(failurePrefix + id + ':' + replacement.failureId) !== null
        for (const record of records) if (record.name === failurePrefix + id + ':' + record.value.failureId && typeof record.value.failureId === 'string' && typeof record.value.error === 'string' && covered.has(record.value.failureId) && storage.getItem(record.name) === record.raw) storage.removeItem(record.name)
        for (const record of retries) {
            const rFailures = record.value.failures as string[]
            const superseded = record.name !== retry?.name && (retry ? rFailures.every((id: string) => retry.failures.includes(id)) : rejected && rFailures.every((failureId: string) => storage.getItem(failurePrefix + id + ':' + failureId) === null))
            if (superseded && storage.getItem(record.name) === record.raw) storage.removeItem(record.name)
        }
    } catch {}
}

function saveFact(id: string, name: string, value: string): void {
    const storage = window.localStorage
    try { storage.setItem(name, value) }
    catch (error) {
        if (!(error && typeof error === 'object' && ('name' in error && error.name === 'QuotaExceededError' || 'message' in error && error.message === 'QuotaExceededError'))) throw error
        compactFacts(id)
        cleanStorage()
        try {
            const legacy = storage.getItem(key)
            const snapshot = diskSnapshot()
            if (snapshot.kind === 'available' && snapshot.legacy.kind === 'available' && snapshot.legacy.jobs.every(job => snapshot.entries.has(jobKey(job)) || completedJobs.has(jobKey(job))) && storage.getItem(key) === legacy) storage.removeItem(key)
        } catch {}
        storage.setItem(name, value)
    }
}

function cleanStorage(): void {
    if (cleaning || typeof window === 'undefined') return
    cleaning = true
    try {
        const storage = window.localStorage
        const candidates: string[] = []
        forEachMutationKey(storage, name => {
            if (name.startsWith(completionPrefix) || name.startsWith(failurePrefix) || name.startsWith(retryPrefix)) candidates.push(name)
        })
        if (candidates.length === 0 && completedJobs.size === 0) return
        saveCompletions()
        const now = Date.now()
        const cutoff = now - completionMaxAge
        const legacy = legacySnapshot()
        const liveIds = legacy.kind === 'unavailable' ? null : new Set<string>()
        if (liveIds && legacy.kind === 'available') {
            for (let i = 0; i < legacy.jobs.length; i++) liveIds.add(jobKey(legacy.jobs[i]))
            if (jobs) for (let i = 0; i < jobs.length; i++) liveIds.add(jobKey(jobs[i]))
            for (const job of unsaved.values()) if (job !== null) liveIds.add(jobKey(job))
        }
        for (let i = 0; i < candidates.length; i++) {
            const name = candidates[i]
            const prefix = name.startsWith(completionPrefix) ? completionPrefix : name.startsWith(failurePrefix) ? failurePrefix : retryPrefix
            const raw = storage.getItem(name)
            if (raw === null) continue
            const completion = prefix === completionPrefix
            const numRaw = completion ? Number(raw) : NaN
            const proven = completion && Number.isFinite(numRaw) && numRaw > 0
            if (proven) rememberCompleted(name.slice(prefix.length))
            if (proven && numRaw >= cutoff) continue
            let value
            if (!proven) { try { value = JSON.parse(raw) } catch {} }
            const id = completion ? name.slice(prefix.length) : typeof value?.id === 'string' && name.startsWith(prefix + value.id + ':') ? value.id : name.slice(prefix.length).split(':').slice(0, 2).join(':')
            if (liveIds === null || liveIds.has(id) || storage.getItem(entryPrefix + id) !== null) continue
            const createdAt = proven ? numRaw : value?.createdAt
            if (!Number.isFinite(createdAt) || createdAt <= 0) {
                if (storage.getItem(name) === raw) storage.setItem(name, JSON.stringify({ ...(value && typeof value === 'object' && !Array.isArray(value) ? value : { orphanedValue: raw }), createdAt: now }))
                continue
            }
            if (createdAt >= cutoff || storage.getItem(name) !== raw) continue
            storage.removeItem(name)
            let restore = true
            try { restore = hasLiveJob(id) || storage.getItem(entryPrefix + id) !== null } catch {}
            if (!restore) {
                if (!completion) { failures.delete(id); acknowledged.delete(id) }
                continue
            }
            if (proven) {
                rememberCompleted(id)
                unsavedCompletions.set(id, raw)
                saveCompletions()
            } else storage.setItem(name, raw)
        }
        for (const [id, observedAt] of completedJobs) if (observedAt < cutoff && !unsavedCompletions.has(id) && (liveIds === null || !liveIds.has(id)) && storage.getItem(entryPrefix + id) === null) {
            completedJobs.delete(id)
            savedInputs.delete(id)
            failures.delete(id)
            acknowledged.delete(id)
        }
    } catch {}
    finally { cleaning = false }
}

function read(snapshot = diskSnapshot()): QueuedMutation[] {
    const { legacy, entries, missing } = snapshot
    const stored = legacy.kind === 'available' ? legacy.jobs : []
    for (const job of [...stored.filter(job => missing.has(jobKey(job)) && !entries.has(jobKey(job)) || !failures.has(jobKey(job))), ...entries.values()]) {
        if (job.status === 'failed') observeFailure(jobKey(job), 'legacy', job.error ?? 'Could not send this action.', job.permanent === true)
    }
    for (const job of stored) if (missing.has(jobKey(job)) && !entries.has(jobKey(job)) && !unsaved.has(jobKey(job)) && !completedJobs.has(jobKey(job))) unsaved.set(jobKey(job), jobs?.find(item => jobKey(item) === jobKey(job)) ?? job)
    const candidate = [...new Map([...(jobs ?? []).map(job => [jobKey(job), job] as const), ...stored.filter(job => !completedJobs.has(jobKey(job))).map(job => [jobKey(job), job] as const), ...[...entries].filter(([id]) => !completedJobs.has(id)), ...(jobs ?? []).map(job => [jobKey(job), job] as const), ...unsaved]).values()].filter((job): job is QueuedMutation => job !== null).sort((left, right) => (left.order ?? left.createdAt) - (right.order ?? right.createdAt) || (jobKey(left) < jobKey(right) ? -1 : jobKey(left) > jobKey(right) ? 1 : 0))
    const updated = candidate.map(job => {
        if (sending.has(job.id) || snapshot.kind === 'unavailable' && !failures.has(jobKey(job))) return job
        const open = [...failures.get(jobKey(job)) ?? []].filter(([id]) => !acknowledged.get(jobKey(job))?.has(id))
        const latest = open.at(-1)?.[1]
        const error = latest?.error ?? null
        const permanent = latest?.permanent === true
        const status = open.length ? 'failed' : 'pending'
        if (job.status === status && job.error === error && (job.permanent === true) === permanent) return job
        const { permanent: _previousPermanent, ...base } = job
        const changed: QueuedMutation = permanent ? { ...base, status, error, permanent: true } : { ...base, status, error }
        if (unsaved.get(jobKey(job))) unsaved.set(jobKey(job), changed)
        return changed
    })
    if (!jobs || updated.length !== jobs.length || updated.some((job, index) => job !== jobs![index])) jobs = updated
    const completed = new Set([...new Set([...jobs.map(jobKey), ...unsaved.keys()])].filter(id => completedJobs.has(id)))
    for (const id of completed) unsaved.set(id, null)
    const active = jobs.filter(job => !completed.has(jobKey(job)) && unsaved.get(jobKey(job)) !== null)
    for (const job of jobs) if (completed.has(jobKey(job)) && job.accountId === sessionOwner()) rejectCompleted(job)
    if (active.length !== jobs.length) jobs = active
    for (const job of jobs) if (job.status === 'failed' && !sending.has(job.id) && job.accountId === sessionOwner()) {
        waiters.get(job.id)?.reject(new Error(job.error ?? 'Could not send this action.'))
        waiters.delete(job.id)
    }
    return jobs
}

function complete(job: QueuedMutation): void {
    rememberCompleted(jobKey(job))
    unsavedCompletions.set(jobKey(job), String(Date.now()))
    unsaved.set(jobKey(job), null)
    jobs = read().filter(item => jobKey(item) !== jobKey(job))
    publish()
    try {
        if (typeof window === 'undefined') return
        window.localStorage.removeItem(entryPrefix + jobKey(job))
        removeFacts(window.localStorage, jobKey(job))
        if (unsavedCompletions.has(jobKey(job))) {
            const snapshot = diskSnapshot()
            if (unsavedCompletions.has(jobKey(job)) && snapshot.legacy.kind === 'available' && snapshot.legacy.jobs.every(item => completedJobs.has(jobKey(item)) || snapshot.entries.has(jobKey(item)))) window.localStorage.removeItem(key)
        }
    } catch {}
    cleanStorage()

}

function saveInput(storage: Storage, id: string, job: QueuedMutation, recoverQuota = true): void {
    for (const [failureId, fact] of failures.get(id) ?? []) if (!acknowledged.get(id)?.has(failureId)) {
        const name = failurePrefix + id + ':' + failureId
        const value = JSON.stringify({ id, failureId, error: fact.error, ...(fact.permanent ? { permanent: true } : {}), createdAt: Date.now() })
        if (recoverQuota) { saveFact(id, name, value); compactFacts(id, { kind: 'failure', failureId }) }
        else storage.setItem(name, value)
    }
    const { permanent: _permanent, ...pendingJob } = job
    storage.setItem(entryPrefix + id, JSON.stringify({ ...pendingJob, status: 'pending', error: null }))
    savedInputs.add(id)
}

function publish(required = false, last?: string): void {
    if (typeof window !== 'undefined') {
        try {
            if (!saveCompletions()) throw new Error('Could not record action completion.')
            const snapshot = diskSnapshot()
            read(snapshot)
            const changes = [...unsaved].sort(([left], [right]) => Number(left === last) - Number(right === last))
            for (const [id, job] of changes) {
                if (job === null) { window.localStorage.removeItem(entryPrefix + id); removeFacts(window.localStorage, id) }
                else saveInput(window.localStorage, id, job)
            }
            unsaved.clear()
            if (snapshot.kind === 'available') try { window.localStorage.setItem(key, JSON.stringify(read(snapshot))) }
            catch (error) {
                console.error('Could not save the pending action list.', error)
                if (!read(snapshot).length) try { window.localStorage.removeItem(key) } catch {}
            }
        } catch (error) {
            if (required) throw new Error('Could not save your pending action. Keep this screen open and retry.')
            console.error('Could not save the result of this action.', error)
        }
    }
    notify()
}

function notify(): void {
    if (notifiedJobs === jobs) return
    notifiedJobs = jobs
    for (const listener of listeners) {
        try { listener() } catch (error) { console.error('Could not update pending actions.', error) }
    }
}

function failMutation(job: QueuedMutation, error: string, generation: number, permanent = false, cause?: unknown): void {
    observeFailure(jobKey(job), factId(), error, permanent)
    const { permanent: _previousPermanent, ...base } = job
    const failed: QueuedMutation = permanent ? { ...base, status: 'failed', error, permanent: true } : { ...base, status: 'failed', error }
    unsaved.set(jobKey(job), failed)
    jobs = read().map(item => jobKey(item) === jobKey(job) ? failed : item)
    publish()
    if (generation === sessionGeneration() && job.accountId === sessionOwner()) {
        waiters.get(job.id)?.reject(cause instanceof Error ? cause : new Error(error))
        waiters.delete(job.id)
    }
}

const noMutations: readonly QueuedMutation[] = []

export function mutationSnapshot(): readonly QueuedMutation[] {
    return sessionOwner() ? read() : noMutations
}

// The shell notice owns disk reconciliation and replay. Row renders must never start either.
export function mutationBadgeSnapshot(): readonly QueuedMutation[] {
    return sessionOwner() ? jobs ?? noMutations : noMutations
}

export function pendingMutations(accountId = sessionOwner()): QueuedMutation[] {
    return mutationSnapshot().filter(job => job.accountId === accountId)
}

/** The changes of this account that are still in the queue. Only a press may read the disk. */
export function waitingChanges(readDisk = false): WaitingChange[] {
    return (readDisk ? pendingMutations() : mutationBadgeSnapshot()).flatMap(({ accountId, change, ...job }) =>
        accountId === sessionOwner() && isBlockingMutation(job) && typeof change?.lock === 'string' && typeof change.target === 'string' ? [change] : [])
}

/** An action on its way can no longer be taken back. */
export function isSendingMutation(accountId = sessionOwner()): boolean {
    return pendingMutations(accountId).some(job => sending.has(job.id))
}

export function hasBlockingMutations(accountId = sessionOwner(), leagueId?: string | null, memberId?: string, checkAdmission = false): boolean {
    if (checkAdmission && held) return true
    const partition = leagueId === undefined ? undefined : partitionKey(leagueId)
    return pendingMutations(accountId).some(job =>
        isBlockingMutation(job) && (partition === undefined || jobPartition(job) === partition
            || (!job.leagueId && memberId && job.rowIds.includes(memberId))),
    )
}

function reconcileStorage(event: StorageEvent) {
    if (!sessionOwner() || (event.key && !event.key.startsWith(mutationKeyPrefix))) return
    read()
    notify()
}

export function subscribeMutations(listener: () => void): () => void {
    if (!listeners.size && typeof window !== 'undefined') window.addEventListener?.('storage', reconcileStorage)
    listeners.add(listener)
    return () => {
        listeners.delete(listener)
        if (!listeners.size && typeof window !== 'undefined') window.removeEventListener?.('storage', reconcileStorage)
    }
}

export function configureMutationReplay(send: Sender, transport: 'api' | 'rpc' = 'api'): void {
    senders.set(transport, send)
    void replayMutations()
}

export function queueMutation<T>(input: MutationInput, id?: string): Promise<T> {
    const selectedId = requestId(id)
    if (input.accountId !== sessionOwner()) return Promise.reject(new Error('Your account changed. Please retry.'))
    const waiting = waiters.get(selectedId)
    if (waiting) { void replayMutations(); return waiting.promise as Promise<T> }
    const completion = completionState(jobKey({ accountId: input.accountId, id: selectedId }))
    if (completion === 'unavailable') return Promise.reject(new Error('Could not read your pending actions. Refresh and retry.'))
    if (completion === 'completed' && jobs?.some(job => job.id === selectedId && job.accountId === input.accountId)) return Promise.reject(new Error('This action completed in another tab. Refresh to see the result.'))
    if (sending.has(selectedId) || unsaved.get(jobKey({ accountId: input.accountId, id: selectedId })) === null || completion === 'completed') return Promise.reject(new Error('This action belongs to an earlier session. Refresh before retrying.'))
    let resolve!: (value: unknown) => void
    let reject!: (error: Error) => void
    const promise = new Promise<unknown>((done, fail) => { resolve = done; reject = fail })
    waiters.set(selectedId, { promise, resolve, reject })
    cleanStorage()
    const previous = read()
    const job: QueuedMutation = previous.find(item => item.id === selectedId && item.accountId === input.accountId)
        ?? withOrder({ ...input, id: selectedId, status: 'pending', error: null, createdAt: Date.now(), order: Math.max(Date.now(), highestOrder + 1),
            ...(expected.has(selectedId) ? { change: expected.get(selectedId)!.change } : {}) }, 0)
    if (!previous.includes(job)) jobs = [...previous, job]
    const previousUnsaved = unsaved.get(jobKey(job))
    unsaved.set(jobKey(job), job)
    try { publish(true, jobKey(job)) } catch (error) {
        jobs = previous
        if (previousUnsaved === undefined) unsaved.delete(jobKey(job))
        else unsaved.set(jobKey(job), previousUnsaved)
        waiters.delete(selectedId)
        reject(error as Error)
        return promise as Promise<T>
    }
    read()
    expected.get(selectedId)?.queued()
    void replayMutations()
    return promise as Promise<T>
}

export function retryMutation(id: string): void {
    cleanStorage()
    const job = read().find(item => item.id === id && item.accountId === sessionOwner())
    if (!job || job.status !== 'failed' || job.permanent) return
    if (unsavedCompletions.size || [...unsaved.values()].some(value => value !== null)) publish(true)
    const ids = [...new Set(['legacy', ...failures.get(jobKey(job))?.keys() ?? []])]
    const name = retryPrefix + jobKey(job) + ':' + factId()
    if (typeof window !== 'undefined') try {
        saveFact(jobKey(job), name, JSON.stringify({ id: jobKey(job), failures: ids, createdAt: Date.now() }))
        compactFacts(jobKey(job), { kind: 'retry', name, failures: ids })
    } catch { throw new Error('Could not save your pending action. Keep this screen open and retry.') }
    acknowledge(jobKey(job), ids)
    read()
    publish()
    void replayMutations()
}

export function discardMutation(id: string): void {
    cleanStorage()
    const job = read().find(item => item.id === id && item.accountId === sessionOwner())
    if (!job || sending.has(job.id)) return
    const keyId = jobKey(job)
    if (typeof window !== 'undefined') {
        if (!saveCompletions()) throw new Error('Could not discard this action. Keep this screen open and retry.')
        // Persist the completion-proof tombstone before removing the entry so stale tabs cannot resurrect or resend it.
        try { saveFact(keyId, completionPrefix + keyId, String(Date.now())) }
        catch { throw new Error('Could not discard this action. Keep this screen open and retry.') }
    }
    rememberCompleted(keyId)
    unsavedCompletions.delete(keyId)
    unsaved.set(keyId, null)
    waiters.get(job.id)?.reject(new Error('This action was discarded.'))
    waiters.delete(job.id)
    jobs = read().filter(item => jobKey(item) !== keyId)
    publish()
    try {
        if (typeof window !== 'undefined') {
            window.localStorage.removeItem(entryPrefix + keyId)
            removeFacts(window.localStorage, keyId)
        }
    } catch {}
    cleanStorage()
    void replayMutations()
}

// Each lane waits only for its own replies, so a slow alert save cannot hold back a roster change or the reverse.
export async function replayMutations(): Promise<void> {
    await Promise.all([replayLane('actions'), replayLane('alerts')])
}

function replayLane(lane: Lane): Promise<void> {
    if (held || !sessionOwner() || !saveCompletions()) return Promise.resolve()
    const generation = sessionGeneration()
    const version = discardVersion
    const valid = () => generation === sessionGeneration() && version === discardVersion
    const running = replays.get(lane)
    if (running?.generation === generation) return running.promise
    if (!senders.size || typeof navigator !== 'undefined' && navigator.onLine === false) return Promise.resolve()
    cleanStorage()
    const task = (async () => {
        while (typeof navigator === 'undefined' || navigator.onLine !== false) {
            if (held || !valid()) return
            if (!saveCompletions()) return
            const candidate = nextRunnableMutation(pendingMutations(), lane, sessionOwner(), senders)
            if (!candidate) { if ([...unsaved.values()].includes(null)) publish(); return }
            const active = sending.get(candidate.id)
            if (active) { await active; continue }
            let state = beforeSend(candidate)
            if (state === 'unavailable') {
                await Promise.resolve()
                if (!valid() || typeof navigator !== 'undefined' && navigator.onLine === false) return
                state = beforeSend(candidate)
            }
            if (held || !valid()) return
            if (state === 'unavailable') {
                failMutation(candidate, 'Could not read your pending actions. Refresh and retry.', generation)
                return
            }
            if (state === 'restart') continue
            if (state === 'completed') {
                unsaved.set(jobKey(candidate), null)
                jobs = jobs?.filter(item => jobKey(item) !== jobKey(candidate))
                rejectCompleted(candidate)
                notify()
                continue
            }
            const job = state
            if (job.status === 'failed') { notify(); continue }
            if (typeof window !== 'undefined' && [...unsaved.values()].some(value => value !== null)) {
                try { publish(true) } catch (cause) {
                    failMutation(job, cause instanceof Error ? cause.message : 'Could not save your pending actions. Refresh and retry.', generation)
                    return
                }
                continue
            }
            const sender = senders.get(job.transport ?? 'api')
            if (!sender) return
            const current = () => valid() && job.accountId === sessionOwner()
            const started = authorization
            let dispatched = false
            const beforeDispatch = () => {
                dispatched = false
                if (!current() || started !== authorization) throw new Error('Authorization interrupted.')
                // Another tab may finish or discard this job during the SDK lookup.
                if (completionState(jobKey(job)) !== 'unproven') throw new Error('Could not confirm this action is pending.')
                dispatched = true
            }
            let finish!: () => void
            sending.set(job.id, new Promise<void>(resolve => { finish = resolve }))
            try {
                const value = await sender(job, beforeDispatch)
                if (version !== discardVersion) return
                if (current() && isCompleted(jobKey(job))) rejectCompleted(job)
                complete(job)
                if (current()) { waiters.get(job.id)?.resolve(value); waiters.delete(job.id) }
            } catch (cause) {
                if (version !== discardVersion) return
                if (isCompleted(jobKey(job))) {
                    if (current()) rejectCompleted(job)
                    jobs = read()
                    notify()
                    return
                }
                if (!dispatched && cause instanceof SessionReadUnavailable && current() && started === authorization) holdMutationReplay(true)
                if (!dispatched && started !== authorization) return
                const permanent = isPermanentRejection(cause)
                if (!permanent && typeof navigator !== 'undefined' && navigator.onLine === false) return
                const error = cause instanceof Error ? cause.message : 'Could not send this action.'
                failMutation(job, error, generation, permanent, cause)
            } finally {
                sending.delete(job.id)
                if (current() && isCompleted(jobKey(job))) rejectCompleted(job)
                finish()
                void replayMutations()
            }
        }
    })()
    replays.set(lane, { generation, promise: task })
    void task.finally(() => {
        if (replays.get(lane)?.promise !== task) return
        replays.delete(lane)
        if (held || !valid()) return
        const next = nextRunnableMutation(pendingMutations(), lane, sessionOwner(), senders)
        notify()
        if (typeof navigator !== 'undefined' && navigator.onLine === false) return
        if (next && !sending.has(next.id)) void replayLane(lane)
    })
    return task
}

onLifecycle(['online'], () => { void replayMutations() })
onSessionCachesCleared(discardPending => {
    for (const waiter of waiters.values()) waiter.reject(new Error('Your account changed. Please retry.'))
    waiters.clear()
    jobs = undefined
    notifiedJobs = undefined
    if (discardPending) {
        discardVersion++
        replays.clear()
        unsaved.clear()
        unsavedCompletions.clear()
        failures.clear()
        acknowledged.clear()
        completedJobs.clear()
        savedInputs.clear()
        highestOrder = 0
        fallbackFactSequence = 0
    }
    for (const listener of listeners) listener()
})

export function mutationRowIds(value: unknown): string[] {
    if (!value || typeof value !== 'object') return []
    const ids = new Set<string>()
    for (const [key, item] of Object.entries(value)) {
        if (/(?:Id|Ids|_id|_ids)$/.test(key)) {
            if (typeof item === 'string') ids.add(item)
            else if (Array.isArray(item)) for (const id of item) if (typeof id === 'string') ids.add(id)
        }
        if (item && typeof item === 'object') for (const id of mutationRowIds(item)) ids.add(id)
    }
    return [...ids]
}
