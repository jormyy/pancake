import { onTestFinished } from 'vitest'
import { queueMutation } from '@/lib/cache/mutation-queue'
import { setSessionOwner } from '@/lib/session-cache-registry'

/** Signs in and gives a change that waits in the queue, as one made offline does. */
export function signInWithQueue(accountId = 'Ava'): () => Promise<never> {
    setSessionOwner(accountId)
    onTestFinished(() => setSessionOwner(null))
    return () => queueMutation({ accountId, leagueId: 'league', rowIds: [], path: '/waits', body: '{}' })
}
