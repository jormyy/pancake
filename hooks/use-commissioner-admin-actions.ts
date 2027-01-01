import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { LeagueInfo } from '@/types/app'
import { apiPost } from '@/lib/shared/api'
import { advanceSeason } from '@/lib/rookieDraft'
import { invalidateSeasonCache } from '@/lib/shared/season'
import { invalidateWeekNumberCache } from '@/lib/shared/week'
import { deleteLeague } from '@/lib/league'
import { confirmAction, showAlert, showSuccess } from '@/lib/alert'
import { decide, type Decision } from '@/lib/decision'
import { todayLeague } from '@/lib/timezone'
import {
    ARCHIVE_LEAGUE_DESCRIPTION,
    commissionerLifecyclePolicy,
    type CommissionerAction,
    type CommissionerActionId,
} from '@/lib/commissioner-settings-policy'

const BUSY = 'Another league change is still being sent. Try again in a moment.'

export function useCommissionerAdminActions({
    ownerId,
    league,
    refresh,
    onDeleted,
    onSeasonAdvanced,
    scheduleStart,
}: {
    ownerId: string | null
    league: LeagueInfo | null
    refresh: () => Promise<void>
    onDeleted: () => void
    onSeasonAdvanced?: () => void
    scheduleStart?: string | null
}) {
    const ownerKey = ownerId && league ? `${ownerId}:${league.id}` : null
    const activeOwnerKeyRef = useRef(ownerKey)
    activeOwnerKeyRef.current = ownerKey
    const mutationSequenceRef = useRef(0)
    const activeMutationRef = useRef<{ ownerKey: string; token: number } | null>(null)
    const [busy, setBusy] = useState<{
        ownerKey: string
        action: CommissionerActionId
        token: number
    } | null>(null)

    useEffect(() => {
        activeOwnerKeyRef.current = ownerKey
        setBusy(null)
        return () => {
            activeOwnerKeyRef.current = null
            activeMutationRef.current = null
        }
    }, [ownerKey])

    const beginMutation = useCallback((capturedOwnerKey: string, action: CommissionerActionId) => {
        // The page may be gone by the time the person answers. Its decision has checked the account and league.
        if (activeOwnerKeyRef.current && activeOwnerKeyRef.current !== capturedOwnerKey) return null
        if (activeMutationRef.current?.ownerKey === capturedOwnerKey) return null
        const mutation = { ownerKey: capturedOwnerKey, token: ++mutationSequenceRef.current }
        activeMutationRef.current = mutation
        setBusy({ ...mutation, action })
        return mutation
    }, [])

    const ownsMutation = useCallback((mutation: { ownerKey: string; token: number }) => (
        activeOwnerKeyRef.current === mutation.ownerKey
        && activeMutationRef.current?.token === mutation.token
    ), [])

    const finishMutation = useCallback((mutation: { ownerKey: string; token: number }) => {
        if (activeMutationRef.current?.token !== mutation.token) return
        activeMutationRef.current = null
        setBusy((current) => current?.token === mutation.token ? null : current)
    }, [])

    const resetOffered = useRef(false)
    resetOffered.current = Boolean(scheduleStart && scheduleStart > todayLeague(league?.timezone))

    const runAdmin = useCallback(async (
        path: string,
        message: string,
        action: CommissionerActionId,
        decision: Decision,
        body: Record<string, unknown> = {},
    ) => {
        if (!ownerKey || !decision.stands()) return
        const mutation = beginMutation(ownerKey, action)
        if (!mutation) { decision.stop(BUSY); return }
        try {
            const result = await apiPost<{ skipped?: boolean }>(path, body)
            if (!ownsMutation(mutation)) return
            if (action === 'generate-schedule' && result?.skipped) {
                showAlert('Schedule already exists', 'A schedule already exists.' + (resetOffered.current ? ' Use Reset & Regenerate Schedule to rebuild it.' : ''), 'info')
            } else showSuccess('Done', message)
        } catch (error) {
            decision.fail(error, ownsMutation(mutation))
        } finally {
            finishMutation(mutation)
        }
    }, [beginMutation, finishMutation, ownerKey, ownsMutation])

    const actions = useMemo(() => {
        const generateSchedule = (force: boolean, decision: Decision) => league ? runAdmin(
            '/sync/matchups',
            force ? 'Schedule reset and regenerated.' : 'Schedule generated successfully.',
            force ? 'reset-schedule' : 'generate-schedule',
            decision,
            { force, leagueId: league.id },
        ) : undefined
        const scheduleActions: CommissionerAction[] = [
            { id: 'generate-schedule', label: 'Generate Season Schedule', onClick: () => generateSchedule(false, decide('generate the schedule')) },
            ...(scheduleStart && scheduleStart > todayLeague(league?.timezone) ? [{
                id: 'reset-schedule' as const,
                label: 'Reset & Regenerate Schedule',
                intent: 'danger' as const,
                description: 'Rebuilds the season schedule for every current member before the first week starts.',
                onClick: () => {
                    const decision = decide('reset the schedule')
                    confirmAction(
                        'Reset Schedule',
                        'This rebuilds the schedule for every current member. Continue?',
                        () => generateSchedule(true, decision),
                        'Reset',
                        true,
                    )
                },
            }] : []),
        ]
        const playoffActions: CommissionerAction[] = [
            {
                id: 'generate-playoffs', label: 'Generate Playoff Bracket',
                onClick: () => league ? runAdmin('/playoffs/generate', 'Playoff bracket is ready.', 'generate-playoffs', decide('generate the playoff bracket'), { leagueId: league.id }) : undefined,
            },
            {
                id: 'advance-playoffs', label: 'Advance Playoff Round',
                onClick: () => league ? runAdmin('/playoffs/advance', 'Next playoff round is ready.', 'advance-playoffs', decide('advance the playoffs'), { leagueId: league.id }) : undefined,
                description: 'Uses completed round results to create the next round. Those results cannot change after advancing.',
            },
        ]
        const annualCycleActions: CommissionerAction[] = [{
            id: 'advance-season',
            label: 'Advance to Next Season',
            intent: 'primary',
            description: 'Closes the current season and rolls all teams into the next league year. The finished season becomes read-only history.',
            onClick: () => {
                if (!league) return
                const decision = decide('advance the season')
                confirmAction(
                    'Advance Season',
                    'This will create a new season, carry rosters forward, and set the league to offseason. Continue?',
                    async () => {
                    if (!ownerKey || !decision.stands()) return
                    const mutation = beginMutation(ownerKey, 'advance-season')
                    if (!mutation) { decision.stop(BUSY); return }
                    try {
                        await advanceSeason(league.id)

                        invalidateSeasonCache(league.id)
                        invalidateWeekNumberCache()
                        if (!ownsMutation(mutation)) return
                        showSuccess('Done', 'Season advanced. Start the rookie draft when ready.')
                        onSeasonAdvanced?.()
                        await refresh()
                    } catch (error) {
                        decision.fail(error, ownsMutation(mutation))
                    } finally {
                        finishMutation(mutation)
                    }
                },
                'Advance',
                true,
                )
            },
        }]
        return commissionerLifecyclePolicy(league?.status ?? 'setup', {
            playoffActions,
            annualCycleActions,
            scheduleActions,
        })
    }, [beginMutation, finishMutation, league, onSeasonAdvanced, ownerKey, ownsMutation, refresh, runAdmin, scheduleStart])

    const handleDeleteLeague = () => {
        if (!league) return
        const decision = decide('archive the league')
        confirmAction(
            'Archive League',
            `${ARCHIVE_LEAGUE_DESCRIPTION} Archive ${league.name}?`,
            async () => {
                if (!ownerKey || !decision.stands()) return
                const mutation = beginMutation(ownerKey, 'delete-league')
                if (!mutation) { decision.stop(BUSY); return }
                try {
                    await deleteLeague(league.id)
                    if (!ownsMutation(mutation)) return
                    await refresh()
                    if (ownsMutation(mutation)) {
                        showSuccess('League archived', 'The league has been archived and hidden from your league list.')
                        onDeleted()
                    }
                } catch (error) {
                    decision.fail(error, ownsMutation(mutation))
                } finally {
                    finishMutation(mutation)
                }
            },
            'Archive League',
            true,
        )
    }

    const busyAction = busy?.ownerKey === ownerKey ? busy.action : null
    return { ...actions, busyAction, handleDeleteLeague }
}
