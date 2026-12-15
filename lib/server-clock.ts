// A phone's clock can be off by minutes, while deadlines such as a draft pick's are stamped by the server.
// Every server response's Date header bounds the gap between the two clocks: the server stamped it at some
// instant between sending the request and receiving the headers. The header drops the milliseconds, and the
// API server stamps a date it refreshes once a second, so the stamped instant is up to two seconds after it.
// The offset is server time minus Date.now(), in milliseconds, and stays 0 until a response carries a Date header.
type Bounds = { low: number; high: number }

let bounds: Bounds | null = null
let offset = 0
const listeners = new Set<() => void>()

export function observeServerDate(header: string | null | undefined, sentAt: number, receivedAt: number): void {
    if (!header) return
    const stamped = Date.parse(header)
    if (!Number.isFinite(stamped) || !Number.isFinite(sentAt) || !Number.isFinite(receivedAt) || receivedAt < sentAt) return
    const sample = { low: stamped - receivedAt, high: stamped + 2_000 - sentAt }
    // Bounds that no longer overlap mean the phone's clock was changed since the earlier responses.
    bounds = bounds && sample.low <= bounds.high && sample.high >= bounds.low
        ? { low: Math.max(bounds.low, sample.low), high: Math.min(bounds.high, sample.high) }
        : sample
    const next = Math.round((bounds.low + bounds.high) / 2)
    if (next === offset) return
    offset = next
    for (const listener of listeners) listener()
}

export function serverClockOffset(): number {
    return offset
}

export function serverClockKnown(): boolean {
    return bounds !== null
}

export function subscribeServerClock(listener: () => void): () => void {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
}
