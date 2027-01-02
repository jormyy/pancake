import { within } from '@/lib/shared/deadline'
import { unanswered } from '@/lib/shared/errors'

const ANSWER_LIMIT_MS = 30_000

/** Ends one request that is not answered in full in time. Put it inside whatever tries again, so that each try has its own time. A file may take longer, so storage has no limit. */
export function limitAnswer(fetcher: typeof fetch, ms = ANSWER_LIMIT_MS): typeof fetch {
    return async (input, init) => {
        const url = input instanceof Request ? input.url : input.toString()
        if (url.includes('/storage/v1/')) return fetcher(input, init)
        const asked = init?.signal ?? (input instanceof Request ? input.signal : undefined)
        const controller = new AbortController()
        const abort = () => controller.abort(asked?.reason)
        if (asked?.aborted) abort()
        else asked?.addEventListener('abort', abort, { once: true })
        const answer = async () => {
            const response = await fetcher(input, { ...init, signal: controller.signal })
            const bytes = await response.arrayBuffer()
            const empty = [101, 204, 205, 304].includes(response.status)
            return new Response(empty ? null : bytes, { status: response.status, statusText: response.statusText, headers: response.headers })
        }
        try {
            return await within(ms, answer(), () => { controller.abort(); return unanswered() })
        } catch (error) {
            // The browser's own words for a lost connection.
            throw error instanceof TypeError && !asked?.aborted ? unanswered() : error
        } finally {
            asked?.removeEventListener('abort', abort)
        }
    }
}
