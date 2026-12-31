// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import ProfileScreen from '@/components/screens/tabs/profile'
import { FeedbackProvider } from '@/components/ui/feedback'
import { configureMutationReplay, pendingMutations, replayMutations, type QueuedMutation } from '@/lib/cache/mutation-queue'
import type { Confirmed } from '@/lib/confirmed-action'
import { clearPersistentCaches } from '@/lib/persistent-cache'
import { sessionOwner, setSessionOwner } from '@/lib/session-cache-registry'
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

beforeEach(() => {
    vi.stubGlobal('navigator', { onLine: false, locks: {
        request: (_name: string, _options: LockOptions, grant: (lock: object) => Promise<unknown>) => grant({}),
    } })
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
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
})

function queueCancellation() {
    const result = cancelWaiverClaim('future' as Confirmed<'cancel'>, 'member', 'league').catch((error: unknown) => error)
    const [job] = pendingMutations()
    expect(job).toMatchObject({ path: '/waivers/claims/future/cancel', status: 'pending' })
    return { job, result }
}

function openProfile() {
    render(<MemoryRouter><FeedbackProvider><ProfileScreen /></FeedbackProvider></MemoryRouter>)
}

async function decide(message: string, choice: 'Cancel' | 'Sign out') {
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    const dialog = within(screen.getByRole('dialog', { name: 'Sign out' }))
    expect(dialog.getByText(message)).toBeTruthy()
    await act(async () => { fireEvent.click(dialog.getByRole('button', { name: choice })) })
}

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

it('keeps the ordinary decision when only another account has unsent work', async () => {
    setSessionOwner('other')
    const { job } = queueCancellation()
    setSessionOwner('manager')
    openProfile()
    await decide(ordinary, 'Cancel')
    expect(pendingMutations('other')).toEqual([job])
})
