import { tokenClaim } from '@/lib/auth-session'
import { sessionGeneration, sessionOwner } from '@/lib/session-cache-registry'

class SessionChangedError extends Error {
    name = 'SessionChangedError'
}

// Removed before the request is sent.
const accountHeader = 'x-pancake-account'

/** Holds a request to the account that made it. The SDK reads the saved session later, when another tab may have signed in. */
export function bindAccount<Request extends { setHeader: (name: string, value: string) => Request }>(request: Request): Request {
    const account = sessionOwner()
    return account ? request.setHeader(accountHeader, account) : request
}

export function assertAccount(userId: string): void {
    if (sessionOwner() !== userId) throw new SessionChangedError('Your account changed. Please retry.')
}

function releaseAccount(init: RequestInit | undefined): RequestInit | undefined {
    const headers = new Headers(init?.headers)
    const account = headers.get(accountHeader)
    if (!account) return init
    headers.delete(accountHeader)
    // A queued action is filed under the current owner, so that must still be the caller too.
    assertAccount(account)
    if (tokenClaim(headers.get('Authorization') ?? '', 'sub') !== account) throw new SessionChangedError('Your account changed. Please retry.')
    return { ...init, headers }
}

const NULL_BODY_STATUSES = new Set([101, 204, 205, 304])

export function fenceDataRequests(fetchImpl: typeof fetch): typeof fetch {
    return async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
        if (!url.includes('/rest/v1/')) return fetchImpl(input, init)
        const generation = sessionGeneration()
        const response = await fetchImpl(input, releaseAccount(init))
        const body = NULL_BODY_STATUSES.has(response.status) ? null : await response.text()
        if (sessionGeneration() !== generation) {
            throw new SessionChangedError('The signed-in user changed while this request was in flight.')
        }
        return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers })
    }
}
