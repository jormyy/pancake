import { EMPTY_COMMISSIONER_SETTINGS_DRAFT } from '@/lib/commissioner-settings-draft'

export function useCommissionerSettingsController() {
    return {
        draft: { ...EMPTY_COMMISSIONER_SETTINGS_DRAFT, allowInactiveTrades: true, playoffWeek: '18', skippedWeeks: [3] },
        authorityReady: true, hasDraft: true, loadState: 'ready', isCommissioner: true,
        lifecycle: { label: 'League setup', actions: [] }, lowerPriorityActions: [],
        playoffCalendar: { ranges: [{ week_number: 3, week_start: '2026-11-02', week_end: '2026-11-08' }] },
        members: [{ id: 'short', team_name: 'J' }, { id: 'long', team_name: 'South Bay Invitational Basketball Club' }],
    }
}

export const useLeagueContext = () => ({ currentLeague: null })
export const useAuth = () => ({ user: null })
