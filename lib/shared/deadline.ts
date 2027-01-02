const WAKE_MS = 3000

/**
 * Calls `onEnd` after `ms`. One that fires late was held back while the device slept, and the answer may be right behind it,
 * so it waits `wake` longer.
 */
export function startDeadline(ms: number, onEnd: () => void, wake = WAKE_MS): () => void {
    const started = Date.now()
    let timer = setTimeout(() => {
        if (Date.now() - started < ms + WAKE_MS) onEnd()
        else timer = setTimeout(onEnd, wake)
    }, ms)
    return () => clearTimeout(timer)
}

/** Settles as `work` does, or rejects with what `onLate` returns once `ms` have passed. */
export async function within<T>(ms: number, work: Promise<T>, onLate: () => Error, wake?: number): Promise<T> {
    let stop = () => {}
    const late = new Promise<never>((_resolve, reject) => { stop = startDeadline(ms, () => reject(onLate()), wake) })
    try {
        return await Promise.race([work, late])
    } finally {
        stop()
    }
}
