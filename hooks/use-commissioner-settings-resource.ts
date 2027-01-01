import { resolveLeagueTimezone } from '@/lib/timezone'
import { useSending } from '@/hooks/use-sending'
import { isSending } from '@/lib/sending'
import { useUnsentFormUpdate } from '@/hooks/use-unsent-form-update'
import { useDraftActivity as useModalActivity } from '@/components/league/draft-room/useDraftActivity'
import { useEffect, useRef, useState } from 'react'
import { LINEUP_SLOT_TYPES } from '@pancake/core'
import type { LeagueInfo } from '@/types/app'
import { fetchUserLeagues, getLeagueMembers, getLeaguePlayoffCalendar, getLineupSlots, updateLeagueConfiguration } from '@/lib/league'
import { apiReadPost } from '@/lib/shared/api'
import { showAlert } from '@/lib/alert'
import { decide, type Decision } from '@/lib/decision'
import { errorCode, getErrorMessage } from '@/lib/shared/errors'
import { COMMISSIONER_SCORING_FIELDS } from '@/lib/commissioner-settings-fields'
import { rosterLimits } from '@/lib/roster-capacity'
import { defaultPlayoffEntrants } from '@/lib/playoff-projection'
import {
    EMPTY_COMMISSIONER_SETTINGS_DRAFT,
    playoffFit,
    playoffSkipConflict,
    buildCommissionerSettingsChange,
    commissionerHydrationDecision,
    sameCommissionerSettingsDraft,
    tradeDeadlineDraftValue,
    tradeVetoModeFromValue,
    waiverModeFromValue,
    type CommissionerSettingsDraft,
} from '@/lib/commissioner-settings-draft'

type MemberOption = { id: string; team_name: string | null }

function remoteDraft(
    league: LeagueInfo,
    slotData: Awaited<ReturnType<typeof getLineupSlots>>,
    memberCount: number,
): CommissionerSettingsDraft {
    const slots = Object.fromEntries(slotData.map((slot) => [slot.slot_type, slot.slot_count]))
    const source = league.scoring_settings && typeof league.scoring_settings === 'object' &&
        !Array.isArray(league.scoring_settings) ? league.scoring_settings : {}
    const rounds = league.playoff_round_lengths ?? league.playoff_round_weeks ?? Array.from({ length: memberCount >= 10 ? 3 : 2 }, () => 1)
    const entrants = league.playoff_entrants ?? defaultPlayoffEntrants(memberCount)
    const roundCount = Math.ceil(Math.log2(entrants))
    const roundInputs = league.playoff_entrants == null && entrants === 2 && rounds.length === 2
        ? [String(rounds[0] + rounds[1])]
        : rounds.map(String)
    if (roundInputs.length < roundCount) roundInputs.unshift('')
    if (roundInputs.length > roundCount) roundInputs.shift()
    const limits = rosterLimits(league)
    if (!limits) throw new Error('League roster limits are missing')
    return {
        timezone: resolveLeagueTimezone(league.timezone),
        teamLimit: String(league.team_limit ?? 10),
        taxiMaxSeasons: league.taxi_max_seasons == null ? '' : String(league.taxi_max_seasons),
        allowInactiveTrades: league.allow_inactive_trades ?? false,
        playoffEntrants: String(entrants),
        playoffRoundCount: String(roundCount),
        skippedWeeks: [],
        rosterSize: String(limits.rosterSize),
        irSlots: String(limits.irSlots),
        taxiSlots: String(limits.taxiSlots),
        auctionBudget: String(league.auction_budget ?? 200),
        playoffWeek: String(league.playoff_start_week ?? 20),
        playoffRoundWeeks: roundInputs,
        weeklyAddLimit: String(league.weekly_add_limit ?? 0),
        waiverMode: waiverModeFromValue(league.waiver_mode),
        faabBudget: String(league.faab_starting_budget ?? 100),
        tradeVetoMode: tradeVetoModeFromValue(league.trade_veto_mode),
        tradeVetoWindowHours: String(league.trade_veto_window_hours ?? 24),
        tradeVetoThresholdPercent: String(league.trade_veto_threshold_percent ?? 50),
        tradeDeadline: tradeDeadlineDraftValue(league.trade_deadline),
        scoring: Object.fromEntries(COMMISSIONER_SCORING_FIELDS.map(({ key }) => [
            key,
            source[key] != null ? String(source[key]) : '0',
        ])),
        slots,
    }
}

export function useCommissionerSettingsResource({
    league,
    ownerId,
    isCommissioner,
    refresh,
    onSaved,
}: {
    league: LeagueInfo | null
    ownerId: string | null
    isCommissioner: boolean
    refresh: () => Promise<void>
    onSaved: () => void
}) {
    const [draft, setDraft] = useState<CommissionerSettingsDraft>(EMPTY_COMMISSIONER_SETTINGS_DRAFT)
    const [baseline, setBaseline] = useState<CommissionerSettingsDraft>(EMPTY_COMMISSIONER_SETTINGS_DRAFT)
    const draftRef = useRef(draft)
    const baselineRef = useRef(baseline)
    const hydratedOwnerKey = useRef<string | null>(null)
    const hydratedSeasonYear = useRef<number | undefined>(undefined)
    const forceHydrate = useRef(false)
    draftRef.current = draft
    baselineRef.current = baseline
    const [members, setMembers] = useState<MemberOption[]>([])
    const [playoffCalendar, setPlayoffCalendar] = useState<Awaited<ReturnType<typeof getLeaguePlayoffCalendar>>>(null)
    const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error' | 'unauthorized'>('loading')
    const [loadOwnerKey, setLoadOwnerKey] = useState<string | null>(null)
    const [loadError, setLoadError] = useState<string | null>(null)
    const [loadAttempt, setLoadAttempt] = useState(0)
    const [seasonRevision, setSeasonRevision] = useState(0)
    const ownerKey = league && ownerId && isCommissioner ? `${ownerId}:${league.id}:${seasonRevision}` : null
    const leagueId = league?.id
    const { canRead, capture, isCurrent, canAct, markReady, blockActions, epoch, ready } = useModalActivity(ownerKey)
    const activeOwnerKey = useRef(ownerKey)
    const mutation = useRef<{ ownerKey: string; token: symbol } | null>(null)
    const reload = () => {
        forceHydrate.current = true
        setLoadAttempt(attempt => attempt + 1)
    }
    // A save for last season is not this season's.
    const settingsTarget = `settings:${playoffCalendar?.seasonYear ?? ''}`
    // Settings read while an earlier save was still going show the values from before it.
    const { target: changing, run: send } = useSending(leagueId ? `league:${leagueId}` : null, (_sent, target) => { if (isSending(target, settingsTarget)) reload() })
    const asking = useRef(false)
    activeOwnerKey.current = ownerKey
    const ownsDraft = hydratedOwnerKey.current === ownerKey
    const reloadSeason = () => {
        // Membership refresh can lag Advance. Retire the old editor before another action can use it.
        blockActions()
        setSeasonRevision(revision => revision + 1)
    }
    useUnsentFormUpdate(Boolean(ownerKey && ownsDraft && JSON.stringify(draft) !== JSON.stringify(baseline)), 'league settings form')

    useEffect(() => {
        activeOwnerKey.current = ownerKey
        return () => {
            activeOwnerKey.current = null
            mutation.current = null
        }
    }, [ownerKey, playoffCalendar?.seasonYear])

    useEffect(() => {
        let cancelled = false
        setLoadOwnerKey(ownerKey)
        if (!isCommissioner) {
            setLoadState('unauthorized')
            setLoadError(null)
            return
        }
        if (!leagueId || !ownerId) {
            setLoadState('loading')
            return
        }
        if (!canRead()) return
        const generation = capture()
        blockActions()
        setLoadState(hydratedOwnerKey.current === ownerKey ? 'ready' : 'loading')
        setLoadError(null)
        Promise.all([getLineupSlots(leagueId), getLeagueMembers(leagueId), getLeaguePlayoffCalendar(leagueId), fetchUserLeagues(ownerId)])
            .then(([slotData, memberData, calendar, memberships]) => {
                if (cancelled || !isCurrent(generation)) return
                const membership = memberships.find(row => row.leagues.id === leagueId && (row.role === 'commissioner' || row.role === 'co_commissioner'))
                if (!membership) { setLoadState('unauthorized'); return }
                const league = membership.leagues
                const nextDraft = { ...remoteDraft(league, slotData, memberData.length), skippedWeeks: calendar?.skippedWeeks ?? [] }
                const seasonChanged = hydratedSeasonYear.current !== calendar?.seasonYear
                if (seasonChanged) mutation.current = null
                const hydration = commissionerHydrationDecision({
                    incomingLeagueId: ownerKey ?? league.id,
                    hydratedLeagueId: hydratedOwnerKey.current,
                    draft: draftRef.current,
                    baseline: baselineRef.current,
                    remote: nextDraft,
                    force: forceHydrate.current || seasonChanged,
                })
                forceHydrate.current = false
                setMembers(memberData)
                setPlayoffCalendar(calendar)
                if (hydration === 'conflict') {
                    setLoadError('League settings changed while you were editing. Reload before making more changes.')
                    setLoadState('error')
                    return
                }
                if (hydration === 'hydrate') {
                    hydratedOwnerKey.current = ownerKey
                    hydratedSeasonYear.current = calendar?.seasonYear
                    setDraft(nextDraft)
                    setBaseline(nextDraft)
                }
                markReady(generation)
                setLoadState('ready')
            })
            .catch((error: unknown) => {
                if (!cancelled && isCurrent(generation)) {
                    setLoadError(getErrorMessage(error) ?? 'Could not load league settings.')
                    setLoadState('error')
                }
            })
        return () => { cancelled = true }
    }, [isCommissioner, leagueId, league?.status, ownerId, loadAttempt, ownerKey, canRead, capture, isCurrent, markReady, blockActions, epoch])

    const skipConflict = playoffSkipConflict(draft, baseline)
    const playoffFitPreview = playoffFit(playoffCalendar?.weeks ?? [], Number(draft.playoffWeek), draft.playoffRoundWeeks.map(Number))
    const playoffFitMessage = playoffFitPreview.status === 'fit' ? `Playoffs end in week ${playoffFitPreview.endWeek} of ${playoffFitPreview.lastAvailableWeek}.`
        : playoffFitPreview.status === 'calendar-unpublished' ? 'Calendar not published. Playoff changes cannot be saved.'
        : playoffFitPreview.status === 'invalid-settings' ? 'Enter positive whole weeks for each playoff round.'
        : `Playoffs need ${playoffFitPreview.requiredWeeks} weeks from week ${draft.playoffWeek}. Last available: week ${playoffFitPreview.lastAvailableWeek}. Choose an earlier start or shorter rounds.`

    const updateField = <Key extends keyof CommissionerSettingsDraft>(
        key: Key,
        value: CommissionerSettingsDraft[Key],
    ) => setDraft((current) => ({ ...current, [key]: value }))

    const updateScoring = (key: string, value: string) => {
        setDraft((current) => ({ ...current, scoring: { ...current.scoring, [key]: value } }))
    }

    const adjustSlot = (type: string, delta: number) => {
        setDraft((current) => ({
            ...current,
            slots: { ...current.slots, [type]: Math.max(0, (current.slots[type] ?? 0) + delta) },
        }))
    }

    /** With a decision, the answer also counts once the page is gone. Without one, nothing is confirmed yet: a second press then waits for the first. */
    const revalidateAuthority = async (decision?: Decision) => {
        if (!ownerId || !leagueId || !canAct() || (!decision && asking.current)) return false
        const generation = capture()
        if (!decision) asking.current = true
        try {
            const memberships = await fetchUserLeagues(ownerId)
            const here = isCurrent(generation)
            if (decision ? !decision.stands() : !here) return false
            if (memberships.some(row => row.leagues.id === leagueId && (row.role === 'commissioner' || row.role === 'co_commissioner'))) return true
            if (!here) return decision?.stop('You can no longer manage this league.') ?? false
            blockActions()
            setLoadState('unauthorized')
        } catch (error) {
            if (isCurrent(generation)) {
                blockActions()
                setLoadState('error')
                setLoadError(getErrorMessage(error) ?? 'Could not verify commissioner access.')
            } else decision?.fail(error)
        } finally {
            if (!decision) asking.current = false
        }
        return false
    }

    const save = async () => {
        if (!canAct() || !ownsDraft || loadState !== 'ready' || !league || !ownerKey) return
        if (activeOwnerKey.current !== ownerKey || mutation.current?.ownerKey === ownerKey ||
            hydratedSeasonYear.current !== playoffCalendar?.seasonYear) return
        const mutationOwnerKey = ownerKey
        const mutationToken = Symbol('commissioner-settings-save')
        const submittedDraft = draft
        const ownsMutation = () => activeOwnerKey.current === mutationOwnerKey && mutation.current?.token === mutationToken
        const change = buildCommissionerSettingsChange(
            submittedDraft,
            baseline,
            league.status,
            COMMISSIONER_SCORING_FIELDS.map(({ key }) => key),
            LINEUP_SLOT_TYPES,
        )
        if ('error' in change) {
            showAlert('Invalid', change.error)
            return
        }
        const decision = decide('save league settings')
        await send(decision, `season+${settingsTarget}`, async write => {
            mutation.current = { ownerKey: mutationOwnerKey, token: mutationToken }
            try {
                if (!await revalidateAuthority(decision)) return
                if (Object.keys(change.updates).some(key => key.startsWith('playoff_'))) {
                    if (playoffFitPreview.status !== 'fit') throw new Error(playoffFitMessage)
                    const fit = await apiReadPost<ReturnType<typeof playoffFit>>('/league/playoff-fit', {
                        leagueId: league.id, start: Number(submittedDraft.playoffWeek), rounds: submittedDraft.playoffRoundWeeks.map(Number),
                    })
                    if (fit.status !== 'fit') throw new Error('Playoffs no longer fit the published calendar. Reload settings.')
                    if (!decision.stands()) return
                }
                if (Object.keys(change.updates).length > 0 || change.slotsChanged) {
                    await write(() => updateLeagueConfiguration(league.id, change.updates, change.slotUpdates, playoffCalendar?.seasonYear ?? null))
                }
                if (!ownsMutation()) return
                setBaseline(submittedDraft)
                await refresh()
                if (!ownsMutation() || !sameCommissionerSettingsDraft(draftRef.current, submittedDraft)) return
                onSaved()
            } catch (error) {
                const here = ownsMutation()
                decision.fail(error, here)
                if (!here) return
                if (errorCode(error) === 'PA014') {
                    reloadSeason()
                    await refresh()
                }
            } finally {
                if (mutation.current?.token === mutationToken) mutation.current = null
            }
        })
    }

    return {
        adjustSlot,
        hasDraft: Boolean(ownerKey && ownsDraft),
        authorityReady: ready && loadState === 'ready',
        revalidateAuthority,
        reloadSeason,
        draft: ownsDraft ? draft : EMPTY_COMMISSIONER_SETTINGS_DRAFT,
        loadError: loadOwnerKey === ownerKey ? loadError : null,
        loadState: ownerKey && loadOwnerKey !== ownerKey ? 'loading' : loadState,
        members: ownsDraft ? members : [],
        playoffFitMessage: skipConflict ?? playoffFitMessage,
        playoffFitStatus: skipConflict ? 'does-not-fit' : playoffFitPreview.status,
        playoffCalendar: ownsDraft ? playoffCalendar : null,
        playoffRoundsNeedReview: ownsDraft && league?.playoff_round_weeks != null &&
            league.playoff_round_weeks.length !== (members.length >= 10 ? 3 : 2) && league.playoff_entrants == null,
        retryLoad: reload,
        save,
        saving: isSending(changing, settingsTarget),
        updateField,
        updateScoring,
    }
}
