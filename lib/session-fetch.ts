import { tokenClaim } from '@/lib/auth-session'
import { sessionGeneration, sessionOwner } from '@/lib/session-cache-registry'
import { RequestError, UNANSWERED, unanswered } from '@/lib/shared/errors'

const ACCOUNT_CHANGED = 'Your account changed. Please retry.'

// Removed before the request is sent.
const accountHeader = 'x-pancake-account'

/** Holds a request to the account that made it. The SDK reads the saved session later, when another tab may have signed in. */
export function bindAccount<Request extends { setHeader: (name: string, value: string) => Request }>(request: Request): Request {
    const account = sessionOwner()
    return account ? request.setHeader(accountHeader, account) : request
}

export function assertAccount(userId: string): void {
    if (sessionOwner() !== userId) throw new Error(ACCOUNT_CHANGED)
}

// The SDK puts a thrown error's class name in front of its words, and people read those. A response keeps the words alone.
const refuse = (status: number, message: string, code = '') => Response.json({ message, code, details: '', hint: '' }, { status })

// A gateway that gave up, or a database connection that broke, says nothing about what was done. Every other answer has its own code.
const BROKEN_CONNECTION = /^(08|57P|PGRST001)/
function gaveUp(status: number, body: string): boolean {
    if (status !== 408 && status < 502) return false
    try {
        const code = (JSON.parse(body) as { code?: unknown } | null)?.code
        return typeof code !== 'string' || !code || BROKEN_CONNECTION.test(code)
    } catch { return true }
}

const NULL_BODY_STATUSES = new Set([101, 204, 205, 304])

export function fenceDataRequests(fetchImpl: typeof fetch): typeof fetch {
    return async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
        if (!url.includes('/rest/v1/')) return fetchImpl(input, init)
        const headers = new Headers(init?.headers)
        const account = headers.get(accountHeader)
        headers.delete(accountHeader)
        // With no signed-in token, renewal has failed so far. The queue keeps the action, and the server refuses it unsigned.
        const signer = tokenClaim(headers.get('Authorization') ?? '', 'sub')
        // A queued action is filed under the current owner, so that must still be the caller too.
        if (account && (sessionOwner() !== account || (signer && signer !== account))) return refuse(409, ACCOUNT_CHANGED)
        const generation = sessionGeneration()
        let response: Response
        try {
            response = await fetchImpl(input, account ? { ...init, headers } : init)
        } catch (error) {
            if (!(error instanceof RequestError) || sessionGeneration() !== generation) throw error
            const { status = 500, message, code } = error
            return refuse(status, message, code ?? (gaveUp(status, '') ? UNANSWERED : undefined))
        }
        const body = NULL_BODY_STATUSES.has(response.status) ? null : await response.text()
        // The server may have acted on it, so callers must read this as unconfirmed, never as refused.
        if (sessionGeneration() !== generation) return refuse(503, 'The signed-in user changed while this request was in flight.', UNANSWERED)
        if (gaveUp(response.status, body ?? '')) return refuse(response.status, unanswered().message, UNANSWERED)
        return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers })
    }
}
