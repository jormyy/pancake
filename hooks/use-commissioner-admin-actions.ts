import { useCallback, useMemo, useRef } from 'react'
import type { LeagueInfo } from '@/types/app'
import { apiPost } from '@/lib/shared/api'
import { advanceSeason } from '@/lib/rookieDraft'
import { invalidateSeasonCache } from '@/lib/shared/season'
import { invalidateWeekNumberCache } from '@/lib/shared/week'
import { deleteLeague } from '@/lib/league'
import { useScope } from '@/hooks/use-scope'
import { useSending } from '@/hooks/use-sending'
import { isSending } from '@/lib/sending'
import { confirmAction, showAlert, showSuccess } from '@/lib/alert'
import { decide, type Decision } from '@/lib/decision'
import { todayLeague } from '@/lib/timezone'
import {
    ARCHIVE_LEAGUE_DESCRIPTION,
    commissionerLifecyclePolicy,
    type CommissionerAction,
    type CommissionerActionId,
} from '@/lib/commissioner-settings-policy'

export function useCommissionerAdminActions({
    ownerId,
    league,
    refresh,
    onDeleted,
    onSeasonAdvanced,
    scheduleStart,
    authorize,
}: {
    ownerId: string | null
    league: LeagueInfo | null
    refresh: () => Promise<void>
    onDeleted: () => void
    onSeasonAdvanced?: () => void
    scheduleStart?: string | null
    /** Runs before an action that its press confirms. One that asks first has been checked before its question. */
    authorize?: (decision: Decision) => Promise<boolean>
}) {
    const ownerKey = ownerId && league ? `${ownerId}:${league.id}` : null
    const scope = useScope(ownerKey)
    const { target: changing, free, run: send } = useSending(league ? `league:${league.id}` : null)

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
        await send(decision, 'season', async write => {
            const visit = scope.ticket()
            try {
                if (action !== 'reset-schedule' && authorize && !await authorize(decision)) return
                const result = await write(() => apiPost<{ skipped?: boolean }>(path, body))
                visit.commit(() => {
                    if (action === 'generate-schedule' && result?.skipped) {
                        showAlert('Schedule already exists', 'A schedule already exists.' + (resetOffered.current ? ' Use Reset & Regenerate Schedule to rebuild it.' : ''), 'info')
                    } else showSuccess('Done', message)
                })
            } catch (error) {
                decision.fail(error, visit.live())
            }
        })
    }, [authorize, ownerKey, scope, send])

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
                    if (!free(decision, 'season')) return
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
                if (!free(decision, 'season')) return
                confirmAction(
                    'Advance Season',
                    'This will create a new season, carry rosters forward, and set the league to offseason. Continue?',
                    () => send(decision, 'season', async write => {
                    if (!decision.stands()) return
                    const visit = scope.ticket()
                    try {
                        await write(() => advanceSeason(league.id))

                        invalidateSeasonCache(league.id)
                        invalidateWeekNumberCache()
                        if (!visit.live()) return
                        showSuccess('Done', 'Season advanced. Start the rookie draft when ready.')
                        onSeasonAdvanced?.()
                        await refresh()
                    } catch (error) {
                        decision.fail(error, visit.live())
                    }
                }),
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
    }, [free, league, onSeasonAdvanced, refresh, runAdmin, scheduleStart, scope, send])

    const handleDeleteLeague = () => {
        if (!league) return
        const decision = decide('archive the league')
        if (!free(decision, 'season')) return
        confirmAction(
            'Archive League',
            `${ARCHIVE_LEAGUE_DESCRIPTION} Archive ${league.name}?`,
            () => send(decision, 'season', async write => {
                if (!decision.stands()) return
                const visit = scope.ticket()
                try {
                    await write(() => deleteLeague(league.id))
                    if (!visit.live()) return
                    await refresh()
                    visit.commit(() => {
                        showSuccess('League archived', 'The league has been archived and hidden from your league list.')
                        onDeleted()
                    })
                } catch (error) {
                    decision.fail(error, visit.live())
                }
            }),
            'Archive League',
            true,
        )
    }

    return { ...actions, seasonChanging: isSending(changing, 'season'), handleDeleteLeague }
}
