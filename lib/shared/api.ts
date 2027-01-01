import { configureMutationReplay, hasBlockingMutations, holdMutationReplay, isMutationReplayHeld, mutationRowIds, SessionReadUnavailable } from '@/lib/cache/mutation-queue'
import { invalidateScreenViews, refreshScreenVersions } from '@/lib/cache/screen-cache'
import { sessionOwner , sessionGeneration } from '@/lib/session-cache-registry'
import { supabase } from '@/lib/supabase'
import { RequestError, UNANSWERED } from '@/lib/shared/errors'
import { createMutationFetch, requestId } from '@/lib/api-client'
import { markUnanswered } from '@/lib/shared/answer'
import { assertMutationOnline, withPwaMutation } from '@/lib/shared/pwa-mutation'

import { API_URL } from '@/lib/shared/api-url'
export { API_URL, resolveDefaultApiUrl } from '@/lib/shared/api-url'
const DEFAULT_API_URL = API_URL
const API_URL_OVERRIDE_KEY = 'PANCAKE_API_URL'
const API_URL_OVERRIDE_PARAM = 'pancake_api_url'

function runtimeApiUrlOverride(): string | null {
    if (process.env.NODE_ENV === 'production') return null
    if (typeof window === 'undefined') return null

    try {
        const paramValue = new URLSearchParams(window.location.search).get(API_URL_OVERRIDE_PARAM)
        if (paramValue) {
            window.localStorage.setItem(API_URL_OVERRIDE_KEY, paramValue)
            return paramValue
        }
        return window.localStorage.getItem(API_URL_OVERRIDE_KEY)
    } catch {
        return null
    }
}

function apiUrl(): string {
    return (runtimeApiUrlOverride() ?? DEFAULT_API_URL).replace(/\/+$/, '')
}

function apiErrorMessage(json: { error?: unknown; message?: unknown } | null, status: number): string {
    const error = typeof json?.error === 'string' && json.error.trim() ? json.error.trim() : null
    const message = typeof json?.message === 'string' && json.message.trim() ? json.message.trim() : null

    return message ?? error ?? `API error: ${status}`
}

async function authHeaders(options: { accessToken?: string; expectedUserId?: string }): Promise<Record<string, string>> {
    let token = options.accessToken
    if (!token) {
        const { data: { session } } = await supabase.auth.getSession()
        if (options.expectedUserId && session?.user.id !== options.expectedUserId) throw new Error('Your account changed. Please retry.')
        token = session?.access_token
    }
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (token) {
        headers['Authorization'] = `Bearer ${token}`
    }
    return headers
}

const DEFAULT_TIMEOUT_MS = 30_000
const timedOut = (timeoutMs: number) => new RequestError(`Request timed out after ${timeoutMs}ms`, { code: UNANSWERED })

interface ApiRequestOptions {
    queueLeagueId?: string
    requestId?: string
    timeoutMs?: number

    accessToken?: string

    expectedUserId?: string
    beforeSend?: () => Promise<void>
}

function isAbortError(err: unknown): boolean {
    if (!err || typeof err !== 'object') return false
    const name = (err as { name?: unknown }).name
    return name === 'AbortError' || name === 'TimeoutError'
}

function wrapAbortAsTimeout(err: unknown, timeoutMs: number): never {
    throw isAbortError(err) ? timedOut(timeoutMs) : err
}

export async function apiReadPost<T = unknown>(
    path: string,
    body: Record<string, unknown>,
    options: ApiRequestOptions = {},
): Promise<T> {
    const id = requestId(options.requestId)
    return sendApiPost<T>(path, JSON.stringify({ ...body, requestId: id }), { ...options, requestId: id })
}

function liveActionPolicy(path: string) {
    if (/^\/trades\/[^/]+\/veto$/.test(path)) {
        return {
            blocked: 'Resolve the pending action before voting or vetoing.',
            stale: 'Your veto or vote was not sent. Review the trade again.',
        }
    }
    const action = /^\/draft\/[^/]+\/([^/]+)$/.exec(path)?.[1]
    if (path === '/draft/start' || path === '/draft/start-rookie' || action === 'start-mock-room') {
        return {
            blocked: 'Resolve the pending action before starting the draft.',
            stale: 'Start was not sent. Check the draft before starting it again.',
        }
    }
    switch (action) {
        case 'pause':
        case 'resume':
            return {
                blocked: `Resolve the pending action before you ${action} the draft.`,
                stale: `The ${action} request was not sent. Check the draft room first.`,
            }
        case 'bid':
            return {
                blocked: 'Resolve the pending action in this league before bidding.',
                stale: 'Check the live draft before bidding again.',
            }
        case 'nominate':
            return {
                blocked: 'Resolve the pending action before nominating a player.',
                stale: 'Check the live draft before nominating again.',
            }
        case 'commissioner-pick':
        case 'rookie-selection':
            return {
                blocked: 'Resolve the pending action before drafting.',
                stale: 'Check the board before drafting again.',
            }
        case 'delete-mock-room':
            return {
                blocked: 'Resolve the pending action before deleting the mock room.',
                stale: 'Check the mock room in League → Draft before deleting it.',
            }
        case 'reset':
            return {
                blocked: 'Resolve the pending action before resetting the draft.',
                stale: 'To reset the draft, confirm again in the draft room.',
            }
        case 'stop':
            return {
                blocked: 'Resolve the pending action before stopping the draft.',
                stale: 'To stop the draft, confirm again in the draft room.',
            }
    }
}

export async function apiPost<T = unknown>(
    path: string,
    body: Record<string, unknown>,
    options: ApiRequestOptions = {},
): Promise<T> {
    const id = requestId(options.requestId ?? (typeof body.requestId === 'string' ? body.requestId : undefined))
    const payload = JSON.stringify({ ...body, requestId: id })
    const accountId = options.expectedUserId ?? sessionOwner()
    const leagueId = options.queueLeagueId ?? (typeof body.leagueId === 'string' ? body.leagueId : null)
    const memberId = options.queueLeagueId && typeof body.memberId === 'string' ? body.memberId : undefined
    const liveAction = liveActionPolicy(path)
    if (liveAction) {
        assertMutationOnline()
        if (!accountId) throw new Error('Your account changed. Please retry.')
    }
    // Only detached logout carries its own token. A room or registration check is additional to admission.
    const owner = options.accessToken ? null : accountId
    const generation = sessionGeneration()
    const interrupted = new Error('Authorization interrupted.')
    const beforeDispatch = () => {
        if (!owner) return
        if (generation !== sessionGeneration() || owner !== sessionOwner()) throw new Error('Your account changed. Please retry.')
        if (hasBlockingMutations(owner, leagueId, memberId, true)) throw interrupted
    }
    const send = () => sendApiPost<T>(path, payload, { ...options, requestId: id, expectedUserId: owner ?? options.expectedUserId }, beforeDispatch)
    const offline = typeof navigator !== 'undefined' && navigator.onLine === false
    const enqueue = (accountId: string) => {
        // During session renewal there may be no pending action for the manager to resolve.
        if (!offline && isMutationReplayHeld() && /^\/draft\/[^/]+\/(nominate|withdraw-nomination|snake-pick|commissioner-pick)$/.test(path)) {
            throw new Error('Check the live draft and try again once your session is restored.')
        }
        if (liveAction) throw new Error(liveAction.blocked)
        if (options.beforeSend) throw new Error('Check your session and try again.')
        const rowIds = [...mutationRowIds(body), ...(path.match(/[0-9a-f]{8}-[0-9a-f-]{27}/gi) ?? [])]
        return withPwaMutation(`API ${path}`, send, { requestId: id, queued: { accountId, leagueId, memberId, rowIds, path, body: payload } })
    }
    if (accountId && (offline || hasBlockingMutations(accountId, leagueId, memberId, !!owner))) return enqueue(accountId)
    try {
        const result = await withPwaMutation(`API ${path}`, send, { requestId: id, waitForOnline: !liveAction })
        refreshAfterMutation(path, leagueId)
        return result
    } catch (error) {
        if (!owner || generation !== sessionGeneration() || owner !== sessionOwner()) throw error
        if (error instanceof SessionReadUnavailable) holdMutationReplay(true)
        else if (error !== interrupted) throw error
        return enqueue(owner)
    }
}

function refreshAfterMutation(path: string, leagueId: string | null): void {
    void Promise.resolve().then(() => {
        if (path.startsWith('/trades/')) invalidateScreenViews(leagueId ?? undefined)
        return refreshScreenVersions(leagueId ?? undefined)
    }).catch(() => undefined)
}

async function sendApiPost<T>(path: string, body: string, options: ApiRequestOptions, beforeDispatch?: () => void): Promise<T> {
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
    const controller = new AbortController()
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<never>((_, reject) => {
        timeoutHandle = setTimeout(() => {
            controller.abort()
            reject(timedOut(timeoutMs))
        }, timeoutMs)
    })

    const request = async (): Promise<T> => {
        let res: Response
        try {
            const generation = sessionGeneration()
            const headers = await authHeaders(options)
            headers['x-request-id'] = options.requestId!
            await options.beforeSend?.()
            const admit = () => {
                if (options.expectedUserId && generation !== sessionGeneration()) throw new Error('Your account changed. Please retry.')
                if (liveActionPolicy(path)) assertMutationOnline()
                beforeDispatch?.()
            }
            const init = { method: 'POST', headers, body, signal: controller.signal, beforeRetry: admit }
            admit()
            res = await createMutationFetch((input, init) => fetch(input, init), sessionGeneration)(`${apiUrl()}${path}`, init)
        } catch (err) {
            wrapAbortAsTimeout(markUnanswered(err), timeoutMs)
        }

        let json: { ok?: unknown; error?: unknown; message?: unknown; code?: unknown } | null = null
        try {
            json = await res!.json()
        } catch (err) {
            const { ok, status } = res!
            if (!ok) throw new RequestError(`API error: ${status}`, { status, code: status === 408 || status >= 502 ? UNANSWERED : undefined })
            throw markUnanswered(err)
        }
        if (!res!.ok || json?.ok === false) {
            throw new RequestError(apiErrorMessage(json, res!.status), {
                code: typeof json?.code === 'string' ? json.code : undefined,
                status: res!.status,
            })
        }
        return json as T
    }

    try {
        return await Promise.race([request(), timeout])
    } finally {
        if (timeoutHandle !== undefined) clearTimeout(timeoutHandle)
    }
}

configureMutationReplay(async (mutation, beforeDispatch) => {
    // A saved command can outlive its turn or authority. A 409 shows the reason and allows discard but not retry.
    const liveAction = liveActionPolicy(mutation.path)
    if (liveAction) throw new RequestError(liveAction.stale, { status: 409 })
    const result = await withPwaMutation(`API ${mutation.path}`, () => sendApiPost(mutation.path, mutation.body, {
        requestId: mutation.id, expectedUserId: mutation.accountId,
    }, beforeDispatch), { requestId: mutation.id })
    refreshAfterMutation(mutation.path, mutation.leagueId)
    return result
})
