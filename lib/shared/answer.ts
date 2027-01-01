import { startDeadline } from '@/lib/shared/deadline'
import { UNANSWERED, unanswered } from '@/lib/shared/errors'

const ANSWER_LIMIT_MS = 30_000

/** Ends a request that is not answered in full in time. A file may take longer, so storage has no limit. */
export function limitAnswer(fetcher: typeof fetch): typeof fetch {
    return async (input, init) => {
        const url = input instanceof Request ? input.url : input.toString()
        if (url.includes('/storage/v1/')) return fetcher(input, init)
        const asked = init?.signal ?? (input instanceof Request ? input.signal : undefined)
        const controller = new AbortController()
        const abort = () => controller.abort(asked?.reason)
        if (asked?.aborted) abort()
        else asked?.addEventListener('abort', abort, { once: true })
        let stop = () => {}
        const late = new Promise<never>((_resolve, reject) => {
            stop = startDeadline(ANSWER_LIMIT_MS, () => { reject(unanswered()); controller.abort() })
        })
        const answer = async () => {
            const response = await fetcher(input, { ...init, signal: controller.signal })
            const bytes = await response.arrayBuffer()
            const empty = [101, 204, 205, 304].includes(response.status)
            return new Response(empty ? null : bytes, { status: response.status, statusText: response.statusText, headers: response.headers })
        }
        try {
            return await Promise.race([answer(), late])
        } catch (error) {
            // The browser's own words for a lost connection.
            throw error instanceof TypeError && !asked?.aborted ? unanswered() : error
        } finally {
            stop()
            asked?.removeEventListener('abort', abort)
        }
    }
}

/** Marks a connection that was lost, keeping the browser's words. */
export function markUnanswered(error: unknown): unknown {
    return error instanceof TypeError ? Object.assign(error, { code: UNANSWERED }) : error
}
