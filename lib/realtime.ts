import type { RealtimeChannel } from '@supabase/supabase-js'
import { readStoredAuthState, supabase } from '@/lib/supabase'
import { onSessionCachesCleared, sessionGeneration, sessionOwner } from '@/lib/session-cache-registry'
import { announceRejoin, isVisible, onLifecycle, readsAllowed } from '@/lib/lifecycle'
import { type FallbackTableChangeWatch, type TableChangeWatch } from '@/lib/realtime-config'

type TableChangeSubscription =
    | { mode: 'per-watch'; watches: TableChangeWatch[] }
    | { mode: 'fallback'; watches: FallbackTableChangeWatch[]; onChange: () => void }

export type RealtimeSubscriptionStatus = 'SUBSCRIBED' | 'TIMED_OUT' | 'CLOSED' | 'CHANNEL_ERROR'
type SubscriptionWithStatus = TableChangeSubscription & {
    onStatus?: (status: RealtimeSubscriptionStatus) => void
    onReconnect?: () => void | boolean | Promise<void | boolean>
}

let channelNonce = 0
const CLOSED_REJOIN_MS = 3_000
export type TableChangeHandle = () => Promise<void>
const subscriptions = new Set<TableChangeHandle>()
let generation = sessionGeneration()
onSessionCachesCleared(() => {
    if (generation === sessionGeneration()) return
    generation = sessionGeneration()
    for (const handle of subscriptions) reportRealtimeCleanup('previous account', unsubscribeFromTableChanges(handle))
})

// A hidden page cannot show a change, so it holds no channels or socket. The dropped status makes each
// subscription reload what it missed once it rejoins.
type Pausable = { pause: () => Promise<void> | void; resume: () => void }
const pausables = new Set<Pausable>()
let pausing: Promise<unknown> = Promise.resolve()
onLifecycle(['visible', 'hidden'], event => {
    if (!pausables.size) return
    if (event === 'visible') {
        // A channel cannot be replaced, or the socket reopened, until the old ones have finished closing.
        void pausing.then(() => { if (isVisible()) for (const pausable of pausables) pausable.resume() })
        return
    }
    // A quick return and hide must still wait for the removals of the earlier hide.
    pausing = Promise.all([pausing, ...[...pausables].map(pausable => pausable.pause())])
        .then(() => isVisible() ? undefined : supabase.realtime.disconnect())
        .catch(error => console.error('Could not pause realtime.', error))
})

// The SDK snapshots its token at subscribe(), before its asynchronous socket authentication finishes.
function joinPrivate(channel: RealtimeChannel, current: () => boolean, report: (status: RealtimeSubscriptionStatus) => void) {
    const owner = sessionOwner()
    const failed = () => {
        if (current()) report('CHANNEL_ERROR')
        return false
    }
    const retry = retryWhenOnline(async () => {
        try {
            let { session } = readStoredAuthState()
            if (!session && owner) {
                await supabase.auth.getSession()
                if (!current()) return
                session = readStoredAuthState().session
            }
            if (!session || session.user.id !== owner) return failed()
            if (session.access_token !== supabase.realtime.accessTokenValue) {
                await supabase.realtime.setAuth(session.access_token)
                if (!current()) return
                const latest = readStoredAuthState().session
                if (!latest || latest.user.id !== owner || latest.access_token !== supabase.realtime.accessTokenValue) return failed()
            }
            // Subscribing opens the socket, and the page may have been hidden during the reads above.
            if (!readsAllowed()) return false
            channel.subscribe(report)
            retry.cancel()
        } catch { return failed() }
    }, () => current() && owner === sessionOwner())
    retry.start()
    return retry.cancel
}

type ChangePayload = Parameters<TableChangeWatch['onChange']>[0]
type HintBatch = { hints: { event?: ChangePayload['eventType']; row?: Record<string, unknown>; payload?: ChangePayload }[] }
type BroadcastListener = { receive: (payload: ChangePayload) => void; status: (status: RealtimeSubscriptionStatus) => void }
type BroadcastConnection = { channel: RealtimeChannel; listeners: Set<BroadcastListener>; status?: RealtimeSubscriptionStatus; stopJoin?: () => void; rebuild: ReturnType<typeof setTimeout> | null; pausable?: Pausable }
const broadcasts = new Map<string, BroadcastConnection>()
const retiringBroadcasts = new Map<string, { channel: RealtimeChannel; pending: Promise<unknown> }>()
const leagueBroadcastTables = new Set([
    'league_change_hints', 'league_members', 'roster_players', 'draft_picks', 'drafts',
    'matchup_forecasts', 'trade_block_items', 'trade_items', 'trade_participants', 'trade_vetos', 'trades',
])

function broadcastTopic(watch: FallbackTableChangeWatch): string | null {
    const match = /^(league_id|draft_id|member_id|user_id|id)=eq\.([^:]+)$/.exec(watch.filter ?? '')
    if (!match) return null
    const [, column, id] = match
    if (column === 'league_id' && leagueBroadcastTables.has(watch.table) || column === 'id' && watch.table === 'leagues') return `l1:league:${id}`
    if (column === 'draft_id' && ['draft_budgets', 'nominations', 'snake_draft_picks'].includes(watch.table)
        || column === 'id' && watch.table === 'drafts') return `l1:draft:${id}`
    if (column === 'member_id' && watch.table === 'waiver_claims') return `l1:member:${id}`
    if (column === 'user_id' && watch.table === 'league_members') return `l1:user:${id}`
    return null
}

function acquireBroadcast(topic: string, listener: BroadcastListener): BroadcastConnection {
    const existing = broadcasts.get(topic)
    if (existing) {
        existing.listeners.add(listener)
        if (existing.status) listener.status(existing.status)
        return existing
    }
    const retiring = retiringBroadcasts.get(topic)
    const connection: BroadcastConnection = {
        channel: retiring?.channel ?? supabase.channel(topic, { config: { private: true } }),
        listeners: new Set([listener]), rebuild: null,
    }
    broadcasts.set(topic, connection)
    const current = () => broadcasts.get(topic) === connection && connection.listeners.size > 0
    const rejoined = rejoinTracker()
    let paused = false
    const report = (status: RealtimeSubscriptionStatus) => {
        connection.status = status
        rejoined(status)
        for (const receiver of connection.listeners) receiver.status(status)
    }
    const open = () => {
        const channel = connection.channel
        channel.on('broadcast', { event: 'change' }, ({ payload }: { payload: ChangePayload | HintBatch }) => {
            if (!payload || typeof payload !== 'object') return
            const changes: ChangePayload[] = 'hints' in payload ? Array.isArray(payload.hints) ? payload.hints.flatMap(hint => {
                if (hint?.payload && typeof hint.payload === 'object') return [hint.payload]
                if (!hint || !hint.row || typeof hint.row !== 'object') return []
                const row = { league_id: topic.split(':')[2], ...hint.row }
                return [{ schema: 'public', table: 'league_change_hints', eventType: hint.event,
                    commit_timestamp: String(hint.row.updated_at ?? ''), errors: [],
                    new: hint.event === 'DELETE' ? {} : row, old: hint.event === 'DELETE' ? row : {},
                } as ChangePayload]
            }) : [] : [payload]
            for (const change of changes) {
                if (!change || change.schema !== 'public' || !['INSERT', 'UPDATE', 'DELETE'].includes(change.eventType)) continue
                for (const receiver of connection.listeners) receiver.receive(change)
            }
        })
        connection.stopJoin = joinPrivate(channel, current, status => {
            if (paused || !current() || connection.channel !== channel) return
            report(status)
            if (status !== 'CLOSED' || connection.rebuild || !current()) return
            connection.rebuild = setTimeout(() => {
                if (!current()) return
                // The pending handle stays set so that the removal's own CLOSED does not schedule another rebuild.
                void removeClosedChannel(channel).then(() => {
                    connection.rebuild = null
                    if (paused || !current()) return
                    connection.channel = supabase.channel(topic, { config: { private: true } })
                    open()
                })
            }, CLOSED_REJOIN_MS)
        })
    }
    connection.pausable = {
        pause: () => {
            if (paused || !connection.stopJoin) return
            paused = true
            connection.stopJoin()
            if (connection.rebuild) clearTimeout(connection.rebuild)
            connection.rebuild = null
            report('CHANNEL_ERROR')
            return removeClosedChannel(connection.channel)
        },
        resume: () => {
            if (!paused) return
            paused = false
            connection.channel = supabase.channel(topic, { config: { private: true } })
            open()
        },
    }
    pausables.add(connection.pausable)
    const start = () => {
        if (!connection.listeners.size) return
        if (retiring) connection.channel = supabase.channel(topic, { config: { private: true } })
        open()
    }
    if (retiring) void retiring.pending.then(start, () => {
        connection.status = 'CHANNEL_ERROR'
        for (const receiver of connection.listeners) receiver.status('CHANNEL_ERROR')
    })
    else start()
    return connection
}

async function releaseBroadcast(topic: string, connection: BroadcastConnection, listener: BroadcastListener): Promise<void> {
    connection.listeners.delete(listener)
    if (connection.listeners.size) return
    if (broadcasts.get(topic) === connection) broadcasts.delete(topic)
    pausables.delete(connection.pausable!)
    if (connection.rebuild) clearTimeout(connection.rebuild)
    connection.rebuild = null
    if (!connection.stopJoin) return
    connection.stopJoin()
    const retiring = { channel: connection.channel, pending: supabase.removeChannel(connection.channel).catch(() => supabase.removeChannel(connection.channel)) }
    retiringBroadcasts.set(topic, retiring)
    try { await retiring.pending }
    finally { if (retiringBroadcasts.get(topic) === retiring) retiringBroadcasts.delete(topic) }
}

// A replaced channel stays registered with the client, and rejoins by itself, until it is removed.
async function removeClosedChannel(channel: RealtimeChannel): Promise<void> {
    try { await supabase.removeChannel(channel) }
    catch (error) { console.error('Could not remove a closed realtime channel.', error) }
}

function subscribeToBroadcasts(subscription: SubscriptionWithStatus, topics: string[]): TableChangeHandle {
    let disposed = false
    let previous: RealtimeSubscriptionStatus | undefined
    const statuses = new Map<string, RealtimeSubscriptionStatus | undefined>(topics.map(topic => [topic, undefined]))
    const room = topics.some(topic => topic.startsWith('l1:draft:'))
    const recovery = subscription.onReconnect ? reconnectRecovery(subscription.onReconnect, room) : null
    const entries = [...new Set(topics)].map(topic => {
        const listener: BroadcastListener = {
            receive: payload => {
                if (disposed) return
                for (const [index, watch] of subscription.watches.entries()) {
                    if (topics[index] !== topic || watch.table !== payload.table || watch.event && watch.event !== '*' && watch.event !== payload.eventType) continue
                    if (subscription.mode === 'per-watch') subscription.watches[index].onChange(payload)
                    else subscription.onChange()
                }
            },
            status: status => {
                statuses.set(topic, status)
                const combined = [...statuses.values()].every(value => value === 'SUBSCRIBED') ? 'SUBSCRIBED'
                    : [...statuses.values()].find(value => value && value !== 'SUBSCRIBED')
                queueMicrotask(() => {
                    if (disposed) return
                    if (!combined || combined === previous) return
                    previous = combined
                    subscription.onStatus?.(combined)
                    recovery?.onStatus(combined)
                })
            },
        }
        return { topic, listener, connection: acquireBroadcast(topic, listener) }
    })
    return async () => {
        disposed = true
        recovery?.cancel()
        await Promise.all(entries.map(({ topic, connection, listener }) => releaseBroadcast(topic, connection, listener)))
    }
}

function reconnectRecovery(reload: NonNullable<SubscriptionWithStatus['onReconnect']>, catchUpOnJoin = false) {
    let joined = false
    let disconnected = catchUpOnJoin
    const recovery = retryWhenOnline(reload, () => joined)
    return {
        onStatus: (status: RealtimeSubscriptionStatus) => {
            joined = status === 'SUBSCRIBED'
            if (!joined) disconnected = true
            else if (disconnected) {
                disconnected = false
                recovery.start()
            }
        },
        cancel: recovery.cancel,
    }
}

function retryWhenOnline(reload: NonNullable<SubscriptionWithStatus['onReconnect']>, current: () => boolean) {
    let disposed = false
    let pending = false
    let inFlight = false
    let attempts = 0
    let retry: ReturnType<typeof setTimeout> | null = null
    const canRead = () => !disposed && current() && readsAllowed()
    const run = async () => {
        if (!pending || inFlight || attempts >= 3 || !canRead()) return
        if (retry) clearTimeout(retry)
        retry = null
        pending = false
        inFlight = true
        attempts += 1
        try {
            if (await reload() === false) pending = true
        } catch (error) {
            pending = true
            if (!disposed) console.error('Could not recover missed realtime updates.', error)
        } finally {
            inFlight = false
            if (pending && canRead() && attempts < 3) {
                retry = setTimeout(() => { retry = null; void run() }, 2_000 * attempts)
            }
        }
    }
    const resume = () => {
        if (!canRead() || !pending) return
        attempts = 0
        void run()
    }
    const stop = onLifecycle(['online', 'visible'], resume)
    return {
        start: () => {
            pending = true
            attempts = 0
            void run()
        },
        cancel: () => {
            disposed = true
            pending = false
            if (retry) clearTimeout(retry)
            stop()
        },
    }
}

export function subscribeToTableChanges(
    channelName: string,
    subscription: SubscriptionWithStatus,
): TableChangeHandle {
    const topics = subscription.watches.map(broadcastTopic)
    const handle = topics.length && topics.every((topic): topic is string => topic !== null)
        ? subscribeToBroadcasts(subscription, topics) : subscribeToPostgres(channelName, subscription)
    subscriptions.add(handle)
    return handle
}

function subscribeToPostgres(channelName: string, subscription: SubscriptionWithStatus): TableChangeHandle {
    const recovery = subscription.onReconnect ? reconnectRecovery(subscription.onReconnect) : null
    const rejoined = rejoinTracker()
    let disposed = false
    let paused = false
    let rebuild: ReturnType<typeof setTimeout> | null = null
    const report = (status: RealtimeSubscriptionStatus) => {
        rejoined(status)
        subscription.onStatus?.(status)
        recovery?.onStatus(status)
    }
    let stopJoin: () => void
    let channel!: RealtimeChannel
    const open = () => {
        const opened = supabase.channel(`${channelName}:${++channelNonce}`, { config: { private: true } })
        channel = opened
        const current = () => !disposed && !paused && channel === opened
        const register = (watch: FallbackTableChangeWatch, onChange: TableChangeWatch['onChange']) => {
            opened.on(
                'postgres_changes',
                {
                    event: watch.event ?? '*',
                    schema: 'public',
                    table: watch.table,
                    ...(watch.filter ? { filter: watch.filter } : {}),
                },
                payload => { if (current()) onChange(payload) },
            )
        }
        if (subscription.mode === 'per-watch') {
            for (const watch of subscription.watches) register(watch, watch.onChange)
        } else {
            for (const watch of subscription.watches) register(watch, subscription.onChange)
        }
        stopJoin = joinPrivate(opened, current, status => {
            if (!current()) return
            report(status)
            if (status !== 'CLOSED' || rebuild) return
            rebuild = setTimeout(() => {
                void removeClosedChannel(opened).then(() => {
                    rebuild = null
                    if (!disposed && !paused) open()
                })
            }, CLOSED_REJOIN_MS)
        })
    }
    open()
    const pausable: Pausable = {
        pause: () => {
            if (paused) return
            paused = true
            stopJoin()
            if (rebuild) clearTimeout(rebuild)
            rebuild = null
            report('CHANNEL_ERROR')
            return removeClosedChannel(channel)
        },
        resume: () => {
            if (!paused) return
            paused = false
            open()
        },
    }
    pausables.add(pausable)
    return async () => {
        disposed = true
        pausables.delete(pausable)
        if (rebuild) clearTimeout(rebuild)
        stopJoin()
        recovery?.cancel()
        await supabase.removeChannel(channel)
    }
}

function rejoinTracker() {
    let lost = false
    return (status: RealtimeSubscriptionStatus) => {
        if (status !== 'SUBSCRIBED') lost = true
        else if (lost) {
            lost = false
            announceRejoin()
        }
    }
}

export function debounceRealtimeRefresh(onChange: () => void, delayMs = 250) {
    let timer: ReturnType<typeof setTimeout> | null = null
    const trigger = () => {
        if (timer) clearTimeout(timer)
        timer = setTimeout(() => {
            timer = null
            onChange()
        }, delayMs)
    }
    const cancel = () => {
        if (!timer) return
        clearTimeout(timer)
        timer = null
    }
    return { trigger, cancel }
}

export async function unsubscribeFromTableChanges(handle: TableChangeHandle): Promise<void> {
    if (subscriptions.delete(handle)) await handle()
}

export async function disposeTableChangeSubscription(
    channel: TableChangeHandle,
    refreshes: { cancel: () => void }[],
): Promise<void> {
    for (const refresh of refreshes) refresh.cancel()
    await unsubscribeFromTableChanges(channel)
}

export function reportRealtimeCleanup(label: string, cleanup: Promise<void>): void {
    void cleanup.catch((error) => {
        console.error(`Could not clean up ${label} realtime subscription.`, error)
    })
}
