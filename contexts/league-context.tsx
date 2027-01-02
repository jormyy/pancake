import { clearScreenViews } from '@/lib/cache/screen-cache'
import { PlayerEligibilityContext } from '@/contexts/player-eligibility-context'
import { createContext, useContext, useState, useEffect, useLayoutEffect, useCallback, useMemo, type PropsWithChildren } from 'react'
import { useLeagues, LeagueMembership } from '@/hooks/use-leagues'
import { useAuth } from '@/hooks/use-auth'
import { useMemberClaimsStream } from '@/hooks/use-member-claims-stream'
import { useLeagueChangeStream } from '@/hooks/use-league-change-stream'
import { readPersistentCache, removePersistentCache, writePersistentCache } from '@/lib/persistent-cache'
import type { LeagueInfo } from '@/types/app'
import { rosterLimits } from '@/lib/roster-capacity'
import { clearTradeComposerDraft } from '@/lib/trade-composer-draft'
import { feedbackBridge } from '@/components/ui/feedback'
import { setTeamInView } from '@/lib/decision'

type LeagueContextType = {
    memberships: LeagueMembership[]
    current: LeagueMembership | null
    currentLeague: LeagueInfo | null
    isCommissioner: boolean
    setCurrent: (m: LeagueMembership) => void
    loading: boolean
    membershipStatus: ReturnType<typeof useLeagues>['membershipStatus']
    membershipValidated: boolean
    membershipError: Error | null
    online: boolean
    refresh: () => Promise<void>
}

const LeagueContext = createContext<LeagueContextType | null>(null)

type LeagueSelection = {
    userId: string | null
    membershipId: string | null
}

const selectedLeagueCacheKey = (userId: string) => `pancake:selected-league:v1:${userId}`

function readSelectedMembershipId(userId: string | null): string | null {
    if (!userId) return null
    const value = readPersistentCache<unknown>(selectedLeagueCacheKey(userId))
    return typeof value === 'string' ? value : null
}

export function LeagueProvider({ children, returningMemberId }: PropsWithChildren<{ returningMemberId?: string }>) {
    const { user } = useAuth()
    const userId = user?.id ?? null
    // Expiry clears the saved selection. Prefer the interrupted visit over the first league, never over a newer selection.
    const persistedMembershipId = useMemo(() => readSelectedMembershipId(userId), [userId]) ?? returningMemberId ?? null
    const [selection, setSelection] = useState<LeagueSelection>(() => ({
        userId,
        membershipId: persistedMembershipId,
    }))
    const currentId = selection.userId === userId ? selection.membershipId : persistedMembershipId
    const { memberships, loading, error: membershipError, membershipStatus, membershipValidated, online, refresh } = useLeagues(currentId)

    const current = useMemo(
        () => userId ? memberships.find((m) => m.id === currentId)
            ?? (currentId && !membershipValidated ? null : memberships[0] ?? null) : null,
        [memberships, currentId, userId, membershipValidated],
    )

    const currentLeague = useMemo(() => current?.leagues ?? null, [current])
    useLayoutEffect(() => setTeamInView(current?.id), [current?.id])
    useLeagueChangeStream(currentLeague?.id, userId, membershipValidated && !membershipError)
    useMemberClaimsStream(current?.id, userId, membershipValidated && !membershipError)

    const isCommissioner = useMemo(() => {
        if (!current || !user) return false
        return current.role === 'commissioner' || current.role === 'co_commissioner'
    }, [current, user])

    const setCurrent = useCallback((m: LeagueMembership) => {
        if (!userId || !memberships.some((membership) => membership.id === m.id)) return
        // A message about one league says nothing true in another.
        if (m.id !== current?.id) { clearScreenViews(); clearTradeComposerDraft(); feedbackBridge.api?.clear() }
        setSelection({ userId, membershipId: m.id })
        writePersistentCache(selectedLeagueCacheKey(userId), m.id)
    }, [memberships, userId, current?.id])

    useEffect(() => {
        setSelection((previous) => previous.userId === userId
            ? previous
            : { userId, membershipId: persistedMembershipId })
    }, [persistedMembershipId, userId])

    useEffect(() => {
        if (!userId || loading || membershipError || !membershipValidated) return
        const validatedId = memberships.some((membership) => membership.id === currentId)
            ? currentId
            : memberships[0]?.id ?? null
        if (currentId && validatedId !== currentId) feedbackBridge.api?.clear()
        setSelection((previous) => (
            previous.userId === userId && previous.membershipId === validatedId
                ? previous
                : { userId, membershipId: validatedId }
        ))
        if (validatedId) writePersistentCache(selectedLeagueCacheKey(userId), validatedId)
        else removePersistentCache(selectedLeagueCacheKey(userId))
    }, [currentId, loading, membershipError, memberships, userId, membershipValidated])

    const value = useMemo<LeagueContextType>(
        () => ({ memberships, current, currentLeague, isCommissioner, setCurrent, loading, refresh, membershipStatus, membershipValidated, membershipError, online }),
        [memberships, current, currentLeague, isCommissioner, setCurrent, loading, refresh, membershipStatus, membershipValidated, membershipError, online],
    )

    return <LeagueContext.Provider value={value}><PlayerEligibilityContext.Provider value={rosterLimits(currentLeague)?.taxiSlots ?? 0}>{children}</PlayerEligibilityContext.Provider></LeagueContext.Provider>
}

export function useLeagueContext() {
    const ctx = useContext(LeagueContext)
    if (!ctx) throw new Error('useLeagueContext must be used within LeagueProvider')
    return ctx
}
