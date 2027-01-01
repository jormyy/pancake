const WAKE_MS = 3000

/** Calls `onEnd` after `ms`. One that fires late was held back while the device slept, and the answer may be right behind it. */
export function startDeadline(ms: number, onEnd: () => void): () => void {
    const started = Date.now()
    let timer = setTimeout(() => {
        if (Date.now() - started < ms + WAKE_MS) onEnd()
        else timer = setTimeout(onEnd, WAKE_MS)
    }, ms)
    return () => clearTimeout(timer)
}
