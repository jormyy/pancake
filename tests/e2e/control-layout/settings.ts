import { EMPTY_COMMISSIONER_SETTINGS_DRAFT } from '@/lib/commissioner-settings-draft'
import type { LeagueInfo } from '@/types/app'

type LeagueFixture = {
    user: { id: string } | null
    current: { id: string; leagues: LeagueInfo } | null
    currentLeague: LeagueInfo | null
    membershipValidated: boolean
    membershipError: Error | null
    refresh: () => Promise<void>
}

const defaults: LeagueFixture = {
    user: null,
    current: null,
    currentLeague: null,
    membershipValidated: false,
    membershipError: null,
    refresh: async () => {},
}

let active: LeagueFixture = defaults

export function setControlLayoutLeague(next: LeagueFixture | null) {
    active = next ?? defaults
}

export function useCommissionerSettingsController() {
    return {
        draft: { ...EMPTY_COMMISSIONER_SETTINGS_DRAFT, allowInactiveTrades: true, playoffWeek: '18', skippedWeeks: [3] },
        authorityReady: true, hasDraft: true, loadState: 'ready', isCommissioner: true,
        lifecycle: { label: 'League setup', actions: [] }, lowerPriorityActions: [],
        playoffCalendar: { ranges: [{ week_number: 3, week_start: '2026-11-02', week_end: '2026-11-08' }] },
        members: [{ id: 'short', team_name: 'J' }, { id: 'long', team_name: 'South Bay Invitational Basketball Club' }],
    }
}

export const useLeagueContext = () => ({
    current: active.current,
    currentLeague: active.currentLeague,
    membershipValidated: active.membershipValidated,
    membershipError: active.membershipError,
    refresh: active.refresh,
})
export const useAuth = () => ({ user: active.user })
