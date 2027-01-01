import { useEffect, useRef, useState } from 'react'
import { useLeagueContext } from '@/contexts/league-context'
import { usePanelActivity } from '@/contexts/panel-activity'
import { useAuth } from '@/hooks/use-auth'
import { useBrowserReadActivity } from '@/hooks/use-browser-read-activity'
import { useLeagueDay } from '@/hooks/use-league-day'
import { useOnlineStatus } from '@/hooks/use-online-status'
import { useScope } from '@/hooks/use-scope'
import { getPlayoffBracket, type BracketMatchup } from '@/lib/bracket'
import { cachedScreenView, readScreenView, subscribeScreenView, type ViewContext } from '@/lib/cache/screen-cache'
import { screenScope } from '@/lib/cache/screen-scope'
import type { RosterView } from '@/lib/cache/view-types'
import { listenForMemberClaimsChanges } from '@/lib/claim-updates'
import type { Draft } from '@/lib/draft'
import { leagueResourceAffects, listenForLeagueChanges } from '@/lib/league-changes'
import { deadlineSummary, hasPickups, type Deadlines } from '@/lib/league/deadlines'
import { onLifecycle } from '@/lib/lifecycle'
import { useIsFocused } from '@/lib/navigation'
import { serverClockOffset } from '@/lib/server-clock'
import { onSessionCachesCleared, sessionGeneration, sessionOwner } from '@/lib/session-cache-registry'
import { todayLeague } from '@/lib/timezone'
import type { LeagueInfo } from '@/types/app'

export type DeadlineSettings = { context?: ViewContext; activeDraft?: Draft | null }

type Waivers = RosterView & { context: {
    league: LeagueInfo
    member: { user_id: string }
    season: { id: string; is_current: boolean }
} }
type VerifiedEntry = { rulesKey: string; data: Deadlines }
type LoadResult =
    | { key: string; kind: 'verified'; data: Deadlines }
    | { key: string; kind: 'stale'; data?: Deadlines }
    | { key: string; kind: 'failed' }

const now = () => Date.now() + serverClockOffset()
const STALE_RECHECK_DELAYS_MS = [1_500, 3_000, 5_000] as const
const verified = new Map<string, VerifiedEntry>()
onSessionCachesCleared(() => { verified.clear() })

function rulesSignature(league: Pick<LeagueInfo, 'timezone' | 'trade_deadline' | 'weekly_add_limit' | 'waiver_mode'>) {
    return JSON.stringify([league.timezone ?? null, league.trade_deadline ?? null, league.weekly_add_limit ?? null, league.waiver_mode ?? null])
}

function isComplete(summary: Deadlines) {
    return !summary.claims?.unknown && !summary.adds?.unknown && !summary.trades.unknown
}

function validRosterIdentity(roster: Waivers, account: string, member: string, league: LeagueInfo, season: string) {
    const ctx = roster.context
    const rules = ctx?.league
    return Boolean(
        ctx && rules
        && ctx.member?.user_id === account && ctx.memberId === member && ctx.leagueId === league.id && rules.id === league.id
        && ctx.seasonId === season && ctx.season?.id === season && ctx.season.is_current && roster.transactionState?.leagueSeasonId === season
        && rules.status === league.status && ctx.today === todayLeague(rules.timezone, new Date(now()))
    )
}

function liveVerified(ownerKey: string | null): VerifiedEntry | undefined {
    if (!ownerKey) return undefined
    const entry = verified.get(ownerKey)
    if (!entry) return undefined
    if (entry.data.refreshAt && entry.data.refreshAt <= now()) {
        verified.delete(ownerKey)
        return undefined
    }
    return entry
}

function savedFromCache(
    account: string,
    member: string,
    league: LeagueInfo,
    season: string,
    startup: boolean,
): { entry: VerifiedEntry; dirty: boolean } | undefined {
    const selected = screenScope('roster', league.id, member, { section: 'waivers' }, account)
    const cached = cachedScreenView<Waivers>(selected)
    if (!cached || cached.value.context?.stale !== false) return undefined
    if (league.status === 'playoffs' && league.trade_deadline && !startup) return undefined
    const roster = cached.value
    if (!validRosterIdentity(roster, account, member, league, season)) return undefined
    const rules = roster.context.league
    const summary = deadlineSummary(rules, startup, roster, null, now())
    if (!isComplete(summary) || (summary.refreshAt && summary.refreshAt <= now())) return undefined
    return { entry: { rulesKey: rulesSignature(rules), data: summary }, dirty: cached.dirty }
}

function savedDeadlines(
    ownerKey: string | null,
    rulesKey: string | null,
    account: string | undefined,
    member: string | undefined,
    league: LeagueInfo | null | undefined,
    season: string | null | undefined,
    startup: boolean,
): { data: Deadlines; current: boolean } | undefined {
    if (!ownerKey || !rulesKey || !account || !member || !league || !season) return undefined
    const selected = screenScope('roster', league.id, member, { section: 'waivers' }, account)
    const cached = cachedScreenView<Waivers>(selected)
    if (!cached) {
        verified.delete(ownerKey)
        return undefined
    }
    const freshCache = !cached.dirty && cached.value.context?.stale === false
    const remembered = liveVerified(ownerKey)
    if (remembered) return { data: remembered.data, current: freshCache && remembered.rulesKey === rulesKey }
    const fromCache = savedFromCache(account, member, league, season, startup)
    if (!fromCache) return undefined
    return { data: fromCache.entry.data, current: !fromCache.dirty && fromCache.entry.rulesKey === rulesKey }
}

export function useMyDeadlines(settings?: DeadlineSettings) {
    const { user } = useAuth()
    const { current, currentLeague: league, membershipValidated, membershipError, refresh } = useLeagueContext()
    const focused = useIsFocused()
    const panel = usePanelActivity()
    const online = useOnlineStatus()
    const day = useLeagueDay(league?.timezone)
    const { active, revision, isCurrent } = useBrowserReadActivity()
    const account = user?.id
    const member = current?.id
    const context = settings?.context
    const season = context?.seasonId
    const draft = settings?.activeDraft
    const startup = Boolean(league && 'hasStartupAuction' in league && league.hasStartupAuction)
        || (draft?.draftType === 'auction' && !draft.isMock && ['pending', 'in_progress', 'paused'].includes(draft.status))
    const allowed = Boolean(account && account === sessionOwner() && membershipValidated && !membershipError && member && league
        && current?.leagues.id === league.id && !league.deleted_at && context?.leagueId === league.id && context.memberId === member
        && focused && panel && online && active)
    const generation = sessionGeneration()
    const [attempt, retry] = useState(0)
    const [needsFresh, setNeedsFresh] = useState(false)
    const skipSavedRef = useRef(false)
    const ownerKey = account && member && league && season
        ? JSON.stringify([generation, account, member, league.id, season, startup, day, league.status])
        : null
    const rulesKey = league ? rulesSignature(league) : null
    const stateKey = JSON.stringify([ownerKey, rulesKey, allowed, revision, attempt])
    const [result, setResult] = useState<LoadResult>()
    const scope = useScope(account, generation, member, league?.id, season, startup, allowed, revision, day, attempt)

    useEffect(() => onLifecycle(['offline'], () => {
        verified.clear()
        skipSavedRef.current = true
        setNeedsFresh(true)
    }), [])

    useEffect(() => {
        if (!allowed || !league || !account || !member || !hasPickups(league.status)) return
        if (!season) { setResult({ key: stateKey, kind: 'failed' }); return }
        if (ownerKey && !skipSavedRef.current && !liveVerified(ownerKey)) {
            const seeded = savedFromCache(account, member, league, season, startup)
            if (seeded) verified.set(ownerKey, seeded.entry)
        }
        const selected = screenScope('roster', league.id, member, { section: 'waivers' }, account)
        const ticket = scope.latest(() => sessionOwner() === account && isCurrent(revision))
        let cutoffTimer: ReturnType<typeof setTimeout> | undefined
        let staleTimer: ReturnType<typeof setTimeout> | undefined
        let running = false
        let pending = false
        let staleAttempts = 0
        const clearTimers = () => {
            clearTimeout(cutoffTimer)
            clearTimeout(staleTimer)
        }
        const scheduleCutoff = (refreshAt: number | undefined) => {
            clearTimeout(cutoffTimer)
            if (refreshAt) cutoffTimer = setTimeout(() => { void load() }, Math.max(1, refreshAt - now()))
        }
        const load = async () => {
            if (!ticket.live()) return
            // A routine check can leave verified facts in place, but not past their server cutoff.
            setResult(previous => {
                if (previous?.key !== stateKey || previous.kind === 'failed') return previous
                const currentValue = previous.data
                if (currentValue?.refreshAt && currentValue.refreshAt <= now()) {
                    if (ownerKey) verified.delete(ownerKey)
                    return previous.kind === 'stale' ? { key: stateKey, kind: 'stale', data: undefined } : undefined
                }
                return previous
            })
            if (running) { pending = true; return }
            clearTimeout(staleTimer)
            running = true
            try {
                const roster = await readScreenView<Waivers>(selected, { force: true })
                if (!ticket.live() || pending) return
                if (!validRosterIdentity(roster, account, member, league, season) || typeof roster.context.stale !== 'boolean') {
                    ticket.commit(() => {
                        clearTimers()
                        staleAttempts = 0
                        if (ownerKey) verified.delete(ownerKey)
                        skipSavedRef.current = false
                        setNeedsFresh(false)
                        setResult({ key: stateKey, kind: 'failed' })
                    })
                    return
                }
                if (roster.context.stale) {
                    ticket.commit(() => {
                        const retained = liveVerified(ownerKey)?.data
                        // Server refresh cooldown can hold publication without emitting a league hint when dirty clears.
                        const delay = STALE_RECHECK_DELAYS_MS[Math.min(staleAttempts, STALE_RECHECK_DELAYS_MS.length - 1)]
                        staleAttempts += 1
                        skipSavedRef.current = false
                        setNeedsFresh(false)
                        setResult({ key: stateKey, kind: 'stale', data: retained })
                        scheduleCutoff(retained?.refreshAt)
                        staleTimer = setTimeout(() => { void load() }, delay)
                    })
                    return
                }
                const rules = roster.context.league
                let final: BracketMatchup | null | undefined
                if (rules.status === 'playoffs' && rules.trade_deadline && !startup) {
                    final = await getPlayoffBracket(league.id, season).then(bracket => bracket.final, () => undefined)
                }
                if (!ticket.live() || pending) return
                const summary = deadlineSummary({ ...rules,
                    timezone: rules.timezone === league.timezone ? rules.timezone : undefined,
                    trade_deadline: rules.trade_deadline === league.trade_deadline ? rules.trade_deadline : undefined,
                }, startup, roster, final, now())
                ticket.commit(() => {
                    clearTimers()
                    staleAttempts = 0
                    if (ownerKey) {
                        if (isComplete(summary)) verified.set(ownerKey, { rulesKey: rulesSignature(rules), data: summary })
                        else verified.delete(ownerKey)
                    }
                    skipSavedRef.current = false
                    setNeedsFresh(false)
                    setResult({ key: stateKey, kind: 'verified', data: summary })
                    scheduleCutoff(summary.refreshAt)
                })
            } catch {
                if (!pending) ticket.commit(() => {
                    clearTimers()
                    staleAttempts = 0
                    if (ownerKey) verified.delete(ownerKey)
                    skipSavedRef.current = false
                    setNeedsFresh(false)
                    setResult({ key: stateKey, kind: 'failed' })
                })
            } finally {
                running = false
                if (pending) { pending = false; void load() }
            }
        }
        const stopRoster = subscribeScreenView(selected, () => {
            if (cachedScreenView(selected)?.dirty) void load()
        })
        const stopClaims = listenForMemberClaimsChanges(member, load)
        const stopLeague = listenForLeagueChanges(league.id, change => {
            if (leagueResourceAffects(change, ['season', 'priority', 'claims', 'waivers', 'faab'], { memberId: member })
                || change.topic === 'roster'
                || (staleAttempts > 0 && change.topic === 'version')
                || (league.status === 'playoffs' && change.topic === 'score')) void load()
        })
        const stopFocus = onLifecycle(['focus', 'rejoin'], load)
        if (!running) void load()
        return () => {
            scope.supersede()
            clearTimers()
            stopRoster()
            stopClaims()
            stopLeague()
            stopFocus()
        }
    }, [scope, stateKey, ownerKey, allowed, league, member, account, season, startup, revision, isCurrent])

    const staticData = allowed && league && !hasPickups(league.status)
        ? deadlineSummary(league, startup, null, null, now())
        : undefined
    const matched = result?.key === stateKey ? result : undefined
    const retained = allowed && league && hasPickups(league.status) && !needsFresh && !matched
        ? savedDeadlines(ownerKey, rulesKey, account, member, league, season, startup)
        : undefined
    const data = allowed
        ? staticData !== undefined
            ? staticData
            : matched
                ? matched.kind === 'failed' ? null : matched.data
                : retained?.data
        : undefined
    const updating = allowed && staticData === undefined && (
        matched?.kind === 'stale'
        || (!matched && Boolean(retained && !retained.current))
    )
    const failed = online && (
        Boolean(membershipError)
        || data === null
        || (!updating && Boolean(data?.claims?.unknown || data?.adds?.unknown || data?.trades.unknown))
    )
    const status = !online
        ? 'Offline. Reconnect to refresh these details.'
        : failed && !data
            ? 'Could not verify deadlines.'
            : updating
                ? 'Updating…'
                : data
                    ? null
                    : 'Checking…'
    return {
        data, status, failed,
        pickups: data ? Boolean(data.claims) : league && hasPickups(league.status),
        retry: () => {
            if (ownerKey) verified.delete(ownerKey)
            skipSavedRef.current = true
            setNeedsFresh(true)
            void refresh()
            retry(value => value + 1)
        },
    }
}
