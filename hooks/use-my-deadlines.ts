import { useEffect, useRef, useState } from 'react'
import { useLeagueContext } from '@/contexts/league-context'
import { usePanelActivity } from '@/contexts/panel-activity'
import { useAuth } from '@/hooks/use-auth'
import { useBrowserReadActivity } from '@/hooks/use-browser-read-activity'
import { useLeagueDay } from '@/hooks/use-league-day'
import { useOnlineStatus } from '@/hooks/use-online-status'
import { useScope } from '@/hooks/use-scope'
import { useSessionGeneration, useSessionOwner } from '@/hooks/use-session-generation'
import { getPlayoffBracket, type BracketMatchup } from '@/lib/bracket'
import { cachedScreenView, invalidateScreenView, readScreenView, subscribeScreenView, type ViewContext } from '@/lib/cache/screen-cache'
import { screenScope } from '@/lib/cache/screen-scope'
import type { RosterView } from '@/lib/cache/view-types'
import { listenForMemberClaimsChanges } from '@/lib/claim-updates'
import type { Draft } from '@/lib/draft'
import { leagueResourceAffects, listenForLeagueChanges } from '@/lib/league-changes'
import { deadlineSummary, hasPickups, type Deadlines } from '@/lib/league/deadlines'
import { onLifecycle } from '@/lib/lifecycle'
import { useIsFocused } from '@/lib/navigation'
import { serverClockOffset } from '@/lib/server-clock'
import { onSessionCachesCleared, sessionOwner } from '@/lib/session-cache-registry'
import { todayLeague } from '@/lib/timezone'
import type { LeagueInfo } from '@/types/app'

export type DeadlineSettings = { context?: ViewContext; activeDraft?: Draft | null }

type LeagueRules = Pick<LeagueInfo, 'id' | 'status' | 'timezone' | 'trade_deadline' | 'weekly_add_limit' | 'waiver_mode'>
type Waivers = RosterView & { context: {
    league: LeagueInfo
    member: { user_id: string }
    season: { id: string; is_current: boolean }
} }
type VerifiedEntry = { rulesKey: string; data: Deadlines }
type LoadResult =
    | { key: string; kind: 'verified'; data: Deadlines }
    | { key: string; kind: 'stale'; data?: Deadlines }
    | { key: string; kind: 'pending' }
    | { key: string; kind: 'failed' }

const now = () => Date.now() + serverClockOffset()
const STALE_RECHECK_DELAYS_MS = [2_000, 4_000, 8_000, 16_000, 30_000, 60_000] as const
const STALE_RECHECK_MAX_MS = 180_000
const verified = new Map<string, VerifiedEntry>()
onSessionCachesCleared(() => { verified.clear() })

function rulesSignature(league: Pick<LeagueInfo, 'timezone' | 'trade_deadline' | 'weekly_add_limit' | 'waiver_mode'>) {
    return JSON.stringify([league.timezone ?? null, league.trade_deadline ?? null, league.weekly_add_limit ?? null, league.waiver_mode ?? null])
}

function isComplete(summary: Deadlines) {
    return !summary.claims?.unknown && !summary.adds?.unknown && !summary.trades.unknown
}

function validRosterIdentity(roster: Waivers, account: string, member: string, league: LeagueRules, season: string) {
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
    league: LeagueRules,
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
    league: LeagueRules | null,
    season: string | null | undefined,
    startup: boolean,
    skipCacheFallback: boolean,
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
    if (skipCacheFallback) return undefined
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
    const generation = useSessionGeneration()
    const owner = useSessionOwner()
    const leagueId = league?.id
    const leagueStatus = league?.status
    const leagueDeleted = Boolean(league?.deleted_at)
    const leagueTimezone = league?.timezone
    const leagueTradeDeadline = league?.trade_deadline
    const leagueWeeklyAddLimit = league?.weekly_add_limit
    const leagueWaiverMode = league?.waiver_mode
    const hasStartupAuction = Boolean(league && 'hasStartupAuction' in league && league.hasStartupAuction)
    const day = useLeagueDay(leagueTimezone)
    const { active, revision, isCurrent } = useBrowserReadActivity()
    const account = user?.id
    const member = current?.id
    const currentLeagueId = current?.leagues.id
    const context = settings?.context
    const contextLeagueId = context?.leagueId
    const contextMemberId = context?.memberId
    const season = context?.seasonId
    const draft = settings?.activeDraft
    const startup = hasStartupAuction
        || (draft?.draftType === 'auction' && !draft.isMock && ['pending', 'in_progress', 'paused'].includes(draft.status))
    const allowed = Boolean(account && account === owner && membershipValidated && !membershipError && member && leagueId && leagueStatus
        && currentLeagueId === leagueId && !leagueDeleted && contextLeagueId === leagueId && contextMemberId === member
        && focused && panel && online && active)
    const rules: LeagueRules | null = leagueId && leagueStatus
        ? {
            id: leagueId,
            status: leagueStatus,
            timezone: leagueTimezone,
            trade_deadline: leagueTradeDeadline,
            weekly_add_limit: leagueWeeklyAddLimit,
            waiver_mode: leagueWaiverMode,
        }
        : null
    const [attempt, retry] = useState(0)
    const [skipCacheFallback, setSkipCacheFallback] = useState(false)
    const prevScopeRef = useRef<{ ownerKey: string; rulesKey: string } | null>(null)
    const ownerKey = account && member && leagueId && leagueStatus && season
        ? JSON.stringify([generation, account, member, leagueId, season, startup, day, leagueStatus])
        : null
    const rulesKey = rules ? rulesSignature(rules) : null
    const stateKey = JSON.stringify([ownerKey, rulesKey, allowed, revision, attempt])
    const [result, setResult] = useState<LoadResult>()
    const scope = useScope(account, generation, member, leagueId, season, startup, allowed, revision, day, rulesKey, attempt)

    useEffect(() => onLifecycle(['offline'], () => {
        verified.clear()
        setSkipCacheFallback(true)
        setResult(undefined)
    }), [])

    useEffect(() => {
        if (!allowed || !leagueId || !leagueStatus || !account || !member || !hasPickups(leagueStatus)) return
        if (!season) { setResult({ key: stateKey, kind: 'failed' }); return }
        const effectRules: LeagueRules = {
            id: leagueId,
            status: leagueStatus,
            timezone: leagueTimezone,
            trade_deadline: leagueTradeDeadline,
            weekly_add_limit: leagueWeeklyAddLimit,
            waiver_mode: leagueWaiverMode,
        }
        const selected = screenScope('roster', leagueId, member, { section: 'waivers' }, account)
        const rememberedBefore = liveVerified(ownerKey)
        const rulesChanged = Boolean(
            (prevScopeRef.current?.ownerKey === ownerKey && prevScopeRef.current.rulesKey !== rulesKey)
            || (rememberedBefore && rememberedBefore.rulesKey !== rulesKey),
        )
        prevScopeRef.current = ownerKey && rulesKey ? { ownerKey, rulesKey } : null
        // Mark the cached roster view dirty and drop prior result state on rule changes so a quick revert cannot show the old value as current or reuse an in-flight read.
        if (rulesChanged) {
            invalidateScreenView(selected)
            setResult(undefined)
        }
        if (ownerKey && !skipCacheFallback && !rememberedBefore) {
            const seeded = savedFromCache(account, member, effectRules, season, startup)
            if (seeded) verified.set(ownerKey, seeded.entry)
        }
        const ticket = scope.latest(() => sessionOwner() === account && isCurrent(revision))
        let cutoffTimer: ReturnType<typeof setTimeout> | undefined
        let staleTimer: ReturnType<typeof setTimeout> | undefined
        let running = false
        let pending = false
        let staleAttempts = 0
        let staleSince: number | null = null
        const clearTimers = () => {
            clearTimeout(cutoffTimer)
            clearTimeout(staleTimer)
        }
        const fail = () => {
            clearTimers()
            staleAttempts = 0
            staleSince = null
            if (ownerKey) verified.delete(ownerKey)
            setResult({ key: stateKey, kind: 'failed' })
        }
        const scheduleCutoff = (refreshAt: number | undefined) => {
            clearTimeout(cutoffTimer)
            if (!refreshAt) return
            cutoffTimer = setTimeout(() => {
                if (!ticket.live()) return
                if (ownerKey) verified.delete(ownerKey)
                setResult(previous => {
                    if (previous?.key === stateKey) {
                        if (previous.kind === 'failed') return previous
                        if (previous.kind === 'stale') return { key: stateKey, kind: 'stale', data: undefined }
                        return { key: stateKey, kind: 'pending' }
                    }
                    return rulesChanged ? { key: stateKey, kind: 'stale', data: undefined } : { key: stateKey, kind: 'pending' }
                })
                void load()
            }, Math.max(1, refreshAt - now()))
        }
        const finish = () => {
            running = false
            if (pending) {
                pending = false
                void load()
            }
        }
        const load = async () => {
            if (!ticket.live()) return
            // A routine check can leave verified facts in place, but not past their server cutoff.
            setResult(previous => {
                if (previous?.key !== stateKey || previous.kind === 'failed' || previous.kind === 'pending') return previous
                const currentValue = previous.data
                if (currentValue?.refreshAt && currentValue.refreshAt <= now()) {
                    if (ownerKey) verified.delete(ownerKey)
                    return previous.kind === 'stale' ? { key: stateKey, kind: 'stale', data: undefined } : { key: stateKey, kind: 'pending' }
                }
                return previous
            })
            if (running) { pending = true; return }
            clearTimeout(staleTimer)
            running = true
            let roster: Waivers
            try {
                roster = await readScreenView<Waivers>(selected, { force: true })
            } catch {
                if (!pending) ticket.commit(fail)
                finish()
                return
            }
            if (!ticket.live() || pending) { finish(); return }
            if (!validRosterIdentity(roster, account, member, effectRules, season) || typeof roster.context.stale !== 'boolean') {
                ticket.commit(fail)
                finish()
                return
            }
            if (roster.context.stale) {
                ticket.commit(() => {
                    const currentNow = now()
                    if (staleSince === null) staleSince = currentNow
                    const remaining = STALE_RECHECK_MAX_MS - (currentNow - staleSince)
                    if (remaining <= 0) {
                        fail()
                        return
                    }
                    const retained = liveVerified(ownerKey)?.data
                    // Server refresh cooldown can hold publication without emitting a league hint when dirty clears.
                    const delay = Math.min(STALE_RECHECK_DELAYS_MS[Math.min(staleAttempts, STALE_RECHECK_DELAYS_MS.length - 1)], remaining)
                    staleAttempts += 1
                    setResult({ key: stateKey, kind: 'stale', data: retained })
                    scheduleCutoff(retained?.refreshAt)
                    staleTimer = setTimeout(() => { void load() }, delay)
                })
                finish()
                return
            }
            const responseRules = roster.context.league
            let final: BracketMatchup | null | undefined
            if (responseRules.status === 'playoffs' && responseRules.trade_deadline && !startup) {
                final = await getPlayoffBracket(leagueId, season).then(bracket => bracket.final, () => undefined)
            }
            if (!ticket.live() || pending) { finish(); return }
            const summary = deadlineSummary({ ...responseRules,
                timezone: responseRules.timezone === leagueTimezone ? responseRules.timezone : undefined,
                trade_deadline: responseRules.trade_deadline === leagueTradeDeadline ? responseRules.trade_deadline : undefined,
            }, startup, roster, final, now())
            ticket.commit(() => {
                clearTimers()
                staleAttempts = 0
                staleSince = null
                if (ownerKey) {
                    if (isComplete(summary)) verified.set(ownerKey, { rulesKey: rulesSignature(responseRules), data: summary })
                    else verified.delete(ownerKey)
                }
                setResult({ key: stateKey, kind: 'verified', data: summary })
                scheduleCutoff(summary.refreshAt)
            })
            finish()
        }
        const stopRoster = subscribeScreenView(selected, () => {
            if (cachedScreenView(selected)?.dirty) void load()
        })
        const stopClaims = listenForMemberClaimsChanges(member, load)
        const stopLeague = listenForLeagueChanges(leagueId, change => {
            if (leagueResourceAffects(change, ['season', 'priority', 'claims', 'waivers', 'faab'], { memberId: member })
                || change.topic === 'roster'
                || (staleSince !== null && change.topic === 'version')
                || (leagueStatus === 'playoffs' && change.topic === 'score')) void load()
        })
        // Becoming visible already starts a read, so the focus that comes with it needs no second one.
        const stopFocus = onLifecycle(['focus', 'rejoin'], event => { if (event === 'rejoin' || !running) void load() })
        scheduleCutoff(liveVerified(ownerKey)?.data.refreshAt)
        if (!running) void load()
        return () => {
            scope.supersede()
            clearTimers()
            stopRoster()
            stopClaims()
            stopLeague()
            stopFocus()
        }
    }, [scope, stateKey, ownerKey, rulesKey, allowed, skipCacheFallback, leagueId, leagueStatus, leagueTimezone, leagueTradeDeadline, leagueWeeklyAddLimit, leagueWaiverMode, member, account, season, startup, revision, isCurrent])

    const staticData = allowed && rules && !hasPickups(rules.status)
        ? deadlineSummary(rules, startup, null, null, now())
        : undefined
    const matched = result?.key === stateKey ? result : undefined
    const retained = allowed && rules && hasPickups(rules.status) && !matched
        ? savedDeadlines(ownerKey, rulesKey, account, member, rules, season, startup, skipCacheFallback)
        : undefined
    const data = allowed
        ? staticData !== undefined
            ? staticData
            : matched
                ? matched.kind === 'failed' ? null : matched.kind === 'pending' ? undefined : matched.data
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
        pickups: data ? Boolean(data.claims) : Boolean(leagueStatus && hasPickups(leagueStatus)),
        retry: () => {
            if (ownerKey) verified.delete(ownerKey)
            setSkipCacheFallback(true)
            void refresh()
            retry(value => value + 1)
        },
    }
}
