import { useEffect, useSyncExternalStore } from 'react'
import { discardMutation, mutationSnapshot, replayMutations, retryMutation, subscribeMutations } from '@/lib/cache/mutation-queue'
import { useSessionGeneration } from '@/hooks/use-session-generation'

export function usePendingMutations(accountId?: string | null, leagueId?: string | null) {
    const jobs = useSyncExternalStore(subscribeMutations, mutationSnapshot, mutationSnapshot)
    const generation = useSessionGeneration()
    useEffect(() => { void replayMutations() }, [generation, accountId])
    const accountJobs = jobs.filter(job => job.accountId === accountId)
    const pending = accountJobs.filter(job => !leagueId || !job.leagueId || job.leagueId === leagueId)
    const failed = pending.find(job => job.status === 'failed')
        ?? accountJobs.find(job => job.status === 'failed')
        ?? null
    return {
        pending,
        failed,
        retry: retryMutation,
        discard: discardMutation,
        isPending: (rowId: string) => pending.some(job => job.rowIds.includes(rowId)),
    }
}
