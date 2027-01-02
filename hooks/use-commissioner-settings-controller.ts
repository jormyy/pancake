import type { CommissionerAction, CommissionerActionId } from '@/lib/commissioner-settings-policy'
import { useRouter } from '@/lib/navigation'
import { useLeagueContext } from '@/contexts/league-context'
import { tradeVetoDescription } from '@/lib/commissioner-settings-policy'
import { useCommissionerAdminActions } from '@/hooks/use-commissioner-admin-actions'
import { useCommissionerOverrides } from '@/hooks/use-commissioner-overrides'
import { useCommissionerSettingsResource } from '@/hooks/use-commissioner-settings-resource'
import { useAuth } from '@/hooks/use-auth'

const ASKS_FIRST: ReadonlySet<CommissionerActionId> = new Set(['reset-schedule', 'advance-season', 'delete-league'])

export function useCommissionerSettingsController() {
    const { currentLeague: league, isCommissioner, refresh } = useLeagueContext()
    const { user } = useAuth()
    const { back, dismissTo, canGoBack } = useRouter()
    const finishSettings = () => {
        if (canGoBack()) back()
        else dismissTo('/league?tab=settings')
    }
    const settings = useCommissionerSettingsResource({
        league,
        ownerId: user?.id ?? null,
        isCommissioner,
        refresh,
        onSaved: finishSettings,
    })
    const overrides = useCommissionerOverrides(user?.id ?? null, league?.id, settings.members, settings.revalidateAuthority)
    const admin = useCommissionerAdminActions({
        ownerId: settings.authorityReady ? user?.id ?? null : null,
        league,
        refresh,
        authorize: settings.revalidateAuthority,
        onSeasonAdvanced: settings.reloadSeason,
        scheduleStart: settings.playoffCalendar?.ranges?.find(week => !settings.playoffCalendar?.skippedWeeks?.includes(week.week_number))?.week_start,
        onDeleted: () => {
            if (canGoBack()) back()
            else dismissTo('/league')
        },
    })

    // A direct save is confirmed by its press, and checks this as it is sent. The others ask first, and leaving before the question ends them.
    const authorize = (ask: () => void | Promise<unknown>) => async () => {
        if (await settings.revalidateAuthority()) await ask()
    }
    const guardAction = (action: CommissionerAction): CommissionerAction => ASKS_FIRST.has(action.id) ? { ...action, onClick: authorize(action.onClick) } : action

    return {
        ...settings,
        ...overrides,
        ...admin,
        handleDeleteLeague: authorize(admin.handleDeleteLeague),
        lifecycle: { ...admin.lifecycle, actions: admin.lifecycle.actions.map(guardAction) },
        lowerPriorityActions: admin.lowerPriorityActions.map(guardAction),
        isCommissioner,
        navigateBack: finishSettings,
        tradeVetoModeDescription: tradeVetoDescription(settings.draft.tradeVetoMode),
    }
}
