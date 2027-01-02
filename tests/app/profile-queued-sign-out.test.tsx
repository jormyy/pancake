// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterAll, afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import ProfileScreen from '@/components/screens/tabs/profile'
import { FeedbackProvider } from '@/components/ui/feedback'
import { configureMutationReplay, pendingMutations, replayMutations, type QueuedMutation } from '@/lib/cache/mutation-queue'
import type { Confirmed } from '@/lib/confirmed-action'
import { clearPersistentCaches } from '@/lib/persistent-cache'
import { sessionOwner, setSessionOwner } from '@/lib/session-cache-registry'
import { supabase } from '@/lib/supabase'
import { cancelWaiverClaim } from '@/lib/waivers'

vi.hoisted(() => {
    vi.stubEnv('EXPO_PUBLIC_SUPABASE_URL', 'https://profile.invalid')
    vi.stubGlobal('BroadcastChannel', undefined)
})
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ auth: {
    initialize: async () => ({ error: null }), signOut: vi.fn(),
} }) }))
vi.mock('@/lib/web-push', () => ({ detachWebPushFromAccount: vi.fn() }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'manager' } }) }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({ current: null, currentLeague: null }) }))
vi.mock('@/hooks/use-profile-resource', () => ({ useProfileResource: () => ({ profileLoaded: true }) }))

const sent: QueuedMutation[] = []
const warning = 'Signing out will discard your unsent actions.'
const ordinary = 'Are you sure you want to sign out?'

const request = vi.fn(
    (_name: string, _options: LockOptions, grant: (lock: object) => Promise<unknown>) => grant({}),
)

beforeEach(() => {
    vi.clearAllMocks()
    vi.stubGlobal('navigator', { onLine: false, locks: { request } })
    setSessionOwner('manager')
    // A replay interrupted before dispatch is not a sent cancellation.
    configureMutationReplay(async (job, beforeDispatch) => {
        beforeDispatch()
        sent.push(job)
        return {}
    })
})

afterEach(() => {
    cleanup()
    clearPersistentCaches()
    setSessionOwner(null)
    sent.length = 0
})

afterAll(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
})

function queueCancellation(cancel = cancelWaiverClaim, read = pendingMutations) {
    const result = cancel('future' as Confirmed<'cancel'>, 'member', 'league').catch(
        (error: unknown) => error,
    )
    const [job] = read()
    expect(job).toMatchObject({ path: '/waivers/claims/future/cancel', status: 'pending' })
    return { job, result }
}

function openProfile() {
    render(<MemoryRouter><FeedbackProvider><ProfileScreen /></FeedbackProvider></MemoryRouter>)
}

function decide(message: string, choice: 'Cancel' | 'Sign out') {
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    return answer(message, choice)
}

async function answer(message: string, choice: 'Cancel' | 'Sign out') {
    const dialog = within(screen.getByRole('dialog', { name: 'Sign out' }))
    expect(dialog.getByText(message)).toBeTruthy()
    await act(async () => { fireEvent.click(dialog.getByRole('button', { name: choice })) })
}

it.each([
    ['before confirmation', 'Cancel'],
    ['before confirmation', 'Sign out'],
    ['before confirmation', 'session replaced'],
    ['while waiting for the lock', 'Cancel'],
    ['while waiting for the lock', 'Sign out'],
] as const)(
    'requires fresh consent for a cancellation saved in another tab %s: %s',
    async (when, choice) => {
        openProfile()
        fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
        expect(screen.getByText(ordinary)).toBeTruthy()

        // Independent queue and session, shared storage, no storage event before the clear.
        vi.resetModules()
        const peer = await import('@/lib/session-cache-registry')
        const waivers = await import('@/lib/waivers')
        const queue = await import('@/lib/cache/mutation-queue')
        peer.setSessionOwner('manager')
        onTestFinished(() => peer.setSessionOwner(null))
        const lock = Promise.withResolvers<void>()
        if (when === 'while waiting for the lock') {
            request.mockImplementationOnce((_name, _options, grant) =>
                lock.promise.then(() => grant({})),
            )
            await answer(ordinary, 'Sign out')
            expect(request).toHaveBeenCalledOnce()
        }
        const { job } = queueCancellation(waivers.cancelWaiverClaim, queue.pendingMutations)

        if (when === 'before confirmation') await answer(ordinary, 'Sign out')
        else await act(async () => lock.resolve())
        expect(supabase.auth.signOut).not.toHaveBeenCalled()
        expect(sessionOwner()).toBe('manager')
        expect(pendingMutations()).toEqual([job])
        if (choice === 'session replaced') {
            setSessionOwner(null)
            setSessionOwner('manager')
        }
        await answer(warning, choice === 'Cancel' ? 'Cancel' : 'Sign out')
        const discarded = choice === 'Sign out'
        expect(supabase.auth.signOut).toHaveBeenCalledTimes(discarded ? 1 : 0)
        expect(sessionOwner()).toBe(discarded ? null : 'manager')
        if (discarded) setSessionOwner('manager')
        expect(pendingMutations()).toEqual(discarded ? [] : [job])

        vi.stubGlobal('navigator', { ...navigator, onLine: true })
        await replayMutations()
        await replayMutations()
        expect(sent).toEqual(discarded ? [] : [job])
        expect(pendingMutations()).toEqual([])
        await decide(ordinary, 'Sign out')
        expect(sessionOwner()).toBeNull()
    },
)

it('warns before discarding an offline waiver cancellation and replays it once after Cancel', async () => {
    openProfile()
    const { job, result } = queueCancellation()
    await decide(warning, 'Cancel')
    expect(sessionOwner()).toBe('manager')
    expect(pendingMutations()).toEqual([job])
    expect(sent).toEqual([])

    vi.stubGlobal('navigator', { onLine: true })
    await replayMutations()
    expect(sent).toEqual([job])
    expect(await result).toBeUndefined()
    expect(pendingMutations()).toEqual([])
    await decide(ordinary, 'Cancel')
})

it('clears the cancellation only after confirming the warning, even on return to the same account', async () => {
    const { result } = queueCancellation()
    openProfile()
    await decide(warning, 'Sign out')
    expect(sessionOwner()).toBeNull()
    expect(await result).toBeInstanceOf(Error)

    setSessionOwner('manager')
    vi.stubGlobal('navigator', { onLine: true })
    await replayMutations()
    expect(pendingMutations()).toEqual([])
    expect(sent).toEqual([])
})

it('says that an action already being sent may still go through', async () => {
    const reply = Promise.withResolvers<object>()
    configureMutationReplay(async (job, beforeDispatch) => { beforeDispatch(); sent.push(job); return reply.promise })
    openProfile()
    const { result } = queueCancellation()
    vi.stubGlobal('navigator', { ...navigator, onLine: true })
    void replayMutations()
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    await decide(`${warning} One is being sent now and may still go through.`, 'Cancel')
    await act(async () => reply.resolve({}))
    expect(await result).toBeUndefined()
})

it('keeps the ordinary decision when only another account has unsent work', async () => {
    setSessionOwner('other')
    const { job } = queueCancellation()
    setSessionOwner('manager')
    openProfile()
    await decide(ordinary, 'Cancel')
    expect(pendingMutations('other')).toEqual([job])
})
