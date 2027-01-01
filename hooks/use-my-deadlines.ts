import { useEffect, useState } from 'react'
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

const now = () => Date.now() + serverClockOffset()
const verified = new Map<string, Deadlines>()
onSessionCachesCleared(() => { verified.clear() })

function validRoster(roster: Waivers, account: string, member: string, league: LeagueInfo, season: string) {
    const ctx = roster.context
    const rules = ctx?.league
    return Boolean(
        ctx && rules
        && ctx.member?.user_id === account && ctx.memberId === member && ctx.leagueId === league.id && rules.id === league.id
        && ctx.seasonId === season && ctx.season?.id === season && ctx.season.is_current && roster.transactionState?.leagueSeasonId === season
        && ctx.stale === false && rules.status === league.status && ctx.today === todayLeague(rules.timezone, new Date(now()))
    )
}

function savedDeadlines(
    cacheKey: string | null,
    account: string | undefined,
    member: string | undefined,
    league: LeagueInfo | null | undefined,
    season: string | null | undefined,
    startup: boolean,
): Deadlines | undefined {
    if (!cacheKey || !account || !member || !league || !season) return undefined
    const selected = screenScope('roster', league.id, member, { section: 'waivers' }, account)
    const cached = cachedScreenView<Waivers>(selected)
    if (!cached || cached.dirty) {
        verified.delete(cacheKey)
        return undefined
    }
    const remembered = verified.get(cacheKey)
    if (remembered) {
        if (!remembered.refreshAt || remembered.refreshAt > now()) return remembered
        verified.delete(cacheKey)
    }
    if (league.status === 'playoffs' && league.trade_deadline && !startup) return undefined
    const roster = cached.value
    if (!validRoster(roster, account, member, league, season)) return undefined
    const rules = roster.context.league
    if (rules.timezone !== league.timezone || rules.trade_deadline !== league.trade_deadline
        || rules.weekly_add_limit !== league.weekly_add_limit || rules.waiver_mode !== league.waiver_mode) return undefined
    const summary = deadlineSummary(rules, startup, roster, null, now())
    if (summary.refreshAt && summary.refreshAt <= now()) return undefined
    return summary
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
    const cacheKey = account && member && league && season
        ? JSON.stringify([generation, account, member, league.id, season, startup, day,
            league.status, league.timezone ?? null, league.trade_deadline ?? null,
            league.weekly_add_limit ?? null, league.waiver_mode ?? null])
        : null
    const stateKey = JSON.stringify([cacheKey, allowed, revision, attempt])
    const [result, setResult] = useState<{ key: string; value: Deadlines | null | undefined }>()
    const scope = useScope(account, generation, member, league?.id, season, startup, allowed, revision, day, attempt)

    useEffect(() => onLifecycle(['offline'], () => {
        verified.clear()
        setNeedsFresh(true)
    }), [])

    useEffect(() => {
        if (!allowed || !league || !account || !member || !hasPickups(league.status)) return
        if (!season) { setResult({ key: stateKey, value: null }); return }
        const selected = screenScope('roster', league.id, member, { section: 'waivers' }, account)
        const ticket = scope.latest(() => sessionOwner() === account && isCurrent(revision))
        let timer: ReturnType<typeof setTimeout> | undefined
        let running = false
        let pending = false
        const load = async () => {
            if (!ticket.live()) return
            // A routine check can leave verified facts in place, but not past their server cutoff.
            setResult(previous => {
                const currentValue = previous?.key === stateKey ? previous.value : undefined
                if (currentValue?.refreshAt && currentValue.refreshAt <= now()) {
                    if (cacheKey) verified.delete(cacheKey)
                    return { key: stateKey, value: undefined }
                }
                return previous
            })
            if (running) { pending = true; return }
            running = true
            try {
                const roster = await readScreenView<Waivers>(selected, { force: true })
                if (!ticket.live() || pending) return
                if (!validRoster(roster, account, member, league, season)) {
                    ticket.commit(() => {
                        if (cacheKey) verified.delete(cacheKey)
                        setNeedsFresh(false)
                        setResult({ key: stateKey, value: null })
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
                    clearTimeout(timer)
                    if (cacheKey) verified.set(cacheKey, summary)
                    setNeedsFresh(false)
                    setResult({ key: stateKey, value: summary })
                    if (summary.refreshAt) timer = setTimeout(load, Math.max(1, summary.refreshAt - now()))
                })
            } catch {
                if (!pending) ticket.commit(() => {
                    if (cacheKey) verified.delete(cacheKey)
                    setNeedsFresh(false)
                    setResult({ key: stateKey, value: null })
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
                || change.topic === 'roster' || (league.status === 'playoffs' && change.topic === 'score')) void load()
        })
        const stopFocus = onLifecycle(['focus', 'rejoin'], load)
        if (!running) void load()
        return () => {
            scope.supersede()
            clearTimeout(timer)
            stopRoster()
            stopClaims()
            stopLeague()
            stopFocus()
        }
    }, [scope, stateKey, cacheKey, allowed, league, member, account, season, startup, revision, isCurrent])

    const staticData = allowed && league && !hasPickups(league.status)
        ? deadlineSummary(league, startup, null, null, now())
        : undefined
    const matched = result?.key === stateKey ? result.value : undefined
    const retained = allowed && league && hasPickups(league.status) && attempt === 0 && !needsFresh && matched === undefined
        ? savedDeadlines(cacheKey, account, member, league, season, startup)
        : undefined
    const data = allowed ? (staticData ?? (matched !== undefined ? matched : retained)) : undefined
    const failed = online && (Boolean(membershipError) || data === null || Boolean(data?.claims?.unknown || data?.adds?.unknown || data?.trades.unknown))
    const status = !online ? 'Offline. Reconnect to refresh these details.'
        : failed && !data ? 'Could not verify deadlines.' : data ? null : 'Checking…'
    return {
        data, status, failed,
        pickups: data ? Boolean(data.claims) : league && hasPickups(league.status),
        retry: () => {
            if (cacheKey) verified.delete(cacheKey)
            void refresh()
            retry(value => value + 1)
        },
    }
}
