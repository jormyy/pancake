import type { PropsWithChildren } from 'react'

/** The gallery renders without a LeagueProvider: no league is selected and times format in a fixed zone. */
const value = {
    memberships: [], current: null, currentLeague: { id: 'league', timezone: 'America/Los_Angeles' }, isCommissioner: false,
    setCurrent: () => {}, loading: false, membershipStatus: 'ready', membershipValidated: true, membershipError: null, online: true,
    refresh: async () => {},
}

export function LeagueProvider({ children }: PropsWithChildren) {
    return children
}

export function useLeagueContext() {
    return value as never
}
