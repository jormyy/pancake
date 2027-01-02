import { configureMutationReplay, hasBlockingMutations, queueMutation, mutationRowIds } from '@/lib/cache/mutation-queue'
import { guardedRpcNames, requestId } from '@/lib/api-client'
import { sessionGeneration, sessionOwner } from '@/lib/session-cache-registry'
import { refreshScreenVersions } from '@/lib/cache/screen-cache'
import { isRefusal, RequestError, UNANSWERED } from '@/lib/shared/errors'
import { releaseQueuedRpcHold, withPwaMutation } from '@/lib/shared/pwa-mutation'

type SavedResponse = { body: string; status: number; headers: [string, string][] }

function rpcLeagueId(body: Record<string, unknown>): string | null {
    if (typeof body.p_league_id === 'string') return body.p_league_id
    const settings = body.p_settings
    if (settings && typeof settings === 'object' && typeof (settings as { leagueId?: unknown }).leagueId === 'string') {
        return (settings as { leagueId: string }).leagueId
    }
    return null
}

export function queuedRpcFetch(fetcher: typeof fetch, origin: string, publicKey: string): typeof fetch {
    const expectedOrigin = new URL(origin).origin
    configureMutationReplay(async (job, beforeDispatch) => withPwaMutation(`RPC ${job.path}`, async () => {
        const generation = sessionGeneration()
        const { supabase } = await import('@/lib/supabase')
        const { data: { session } } = await supabase.auth.getSession()
        if (session?.user.id !== job.accountId) throw new Error('Your account changed. Please retry.')
        const init = { method: 'POST', headers: { Authorization: `Bearer ${session.access_token}`, apikey: publicKey, 'x-request-id': job.id, 'Content-Type': 'application/json' }, body: job.body, beforeRetry: beforeDispatch }
        beforeDispatch()
        const response = await fetcher(`${origin}${job.path}`, init)
        const body = await response.text()
        if (!response.ok) {
            let message = 'Could not send this action.'
            let code: string | undefined
            try {
                const parsed = JSON.parse(body) as { message?: unknown; code?: unknown }
                if (typeof parsed.message === 'string' && parsed.message.trim()) message = parsed.message.trim()
                if (typeof parsed.code === 'string') code = parsed.code
            } catch {}
            throw new RequestError(message, { code: isRefusal(response.status, code) ? code : UNANSWERED, status: response.status })
        }
        if (generation === sessionGeneration() && sessionOwner() === job.accountId && job.path === '/rest/v1/rpc/save_client_settings_atomic') {
            try {
                const { confirmNotificationPreferences } = await import('@/lib/notification-preferences')
                if (generation === sessionGeneration() && sessionOwner() === job.accountId) {
                    confirmNotificationPreferences(job)
                }
            }
            catch (error) { console.error('Could not refresh notification settings.', error) }
        }
        void refreshScreenVersions(job.leagueId ?? undefined).catch(() => undefined)
        return { body, status: response.status, headers: [...response.headers] } satisfies SavedResponse
    }, { requestId: job.id }), 'rpc')
    return async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : input.toString())
        const name = url.pathname.match(/^\/rest\/v1\/rpc\/([^/]+)$/)?.[1]
        const accountId = sessionOwner()
        if (!accountId || !name || !guardedRpcNames.has(name) || typeof init?.body !== 'string' || url.origin !== expectedOrigin) return fetcher(input, init)
        const payload = init.body
        const body = JSON.parse(payload) as Record<string, unknown>
        const leagueId = rpcLeagueId(body)
        const headers = new Headers(init.headers ?? (input instanceof Request ? input.headers : undefined))
        const id = requestId(typeof body.p_request_id === 'string' ? body.p_request_id : headers.get('x-request-id') ?? undefined)
        const blocked = () => hasBlockingMutations(accountId, leagueId, undefined, true)
        const enqueue = async () => {
            const rowIds = mutationRowIds(body)
            const pending = queueMutation<SavedResponse>({ accountId, leagueId, rowIds, path: url.pathname + url.search, body: payload, transport: 'rpc' }, id)
            releaseQueuedRpcHold(name)
            const saved = await pending
            return new Response(saved.status === 204 ? null : saved.body, { status: saved.status, headers: saved.headers })
        }
        if (typeof navigator !== 'undefined' && navigator.onLine === false || blocked()) return enqueue()
        headers.set('x-request-id', id)
        const interrupted = new Error('Authorization interrupted.')
        const request = { ...init, headers, beforeRetry: () => { if (blocked()) throw interrupted } }
        try {
            const response = await fetcher(input, request)
            if (response.ok) void refreshScreenVersions(leagueId ?? undefined).catch(() => undefined)
            return response
        } catch (error) {
            if (error !== interrupted) throw error
            return enqueue()
        }
    }
}
