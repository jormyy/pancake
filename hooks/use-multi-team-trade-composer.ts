import { useDraftActivity as useModalActivity } from '@/components/league/draft-room/useDraftActivity'
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import { getRostersForMembers, type RosterPlayer } from '@/lib/roster'
import { EMPTY_AVG_MAP, EMPTY_STATS_MAP, getRosterStatsMaps } from '@/lib/roster-stats'
import { getPicksByIds, getPicksForMembers, type Trade, type TradePickItem } from '@/lib/trades'
import { getErrorMessage } from '@/lib/shared/errors'
import { deferLeagueRefresh, leaguePickSlotsChanged, listenForLeagueChanges } from '@/lib/league-changes'
import { useScope } from '@/hooks/use-scope'
import {
    buildMultiTeamTradeItems,
    createMultiTeamTradeState,
    multiTeamTradeReducer,
    multiTeamTradeStateFromTrade,
    multiTeamTradeStateFromItems,
    resolvedDestination,
} from '@/lib/multi-team-trade-state'
import { withTradeRosterValues } from '@/lib/trade-player-values'
import { isTradeableRosterPlayer } from '@/lib/trade-assets'
import type { TradeComposerMember, TradeParticipantView } from '@/lib/trade-ui-model'

type UseMultiTeamTradeComposerArgs = {
    enabled: boolean
    myMemberId: string
    leagueId: string
    myTeamName: string
    members: TradeComposerMember[]
    allowInactiveTrades?: boolean
    faabEnabled: boolean
    recipientMemberId?: string
}

export function useMultiTeamTradeComposer({
    enabled,
    myMemberId,
    leagueId,
    myTeamName,
    members,
    faabEnabled,
    allowInactiveTrades = false,
    recipientMemberId,
}: UseMultiTeamTradeComposerArgs) {
    const { canRead, capture, isCurrent, epoch } = useModalActivity(leagueId && myMemberId ? `${leagueId}:${myMemberId}` : null)
    const assetsEpoch = useRef<number | null>(null)
    const [composerState, dispatch] = useReducer(multiTeamTradeReducer, myMemberId, createMultiTeamTradeState)
    const [participantAssets, setParticipantAssets] = useState<{
        rosters: Record<string, RosterPlayer[]>
        picks: Record<string, TradePickItem[]>
    }>({ rosters: {}, picks: {} })
    const participantRosters = participantAssets.rosters
    const participantPicks = participantAssets.picks
    const [pickRevision, setPickRevision] = useState(0)
    const loadedPickRevision = useRef(0)
    const [unavailablePicks, setUnavailablePicks] = useState<Record<string, TradePickItem>>({})
    const [unavailablePickError, setUnavailablePickError] = useState<string | null>(null)
    const unavailablePickScope = useScope(leagueId, myMemberId)
    const [avgMap, setAvgMap] = useState(EMPTY_AVG_MAP)
    const [avgStatsMap, setAvgStatsMap] = useState(EMPTY_STATS_MAP)
    const [rosterLoading, setRosterLoading] = useState(false)
    // A failed slot refresh records the pick revision it read, so its error holds until a later read of the picks succeeds.
    const [rosterError, setRosterError] = useState<{ message: string; pickRevision?: number } | null>(null)
    const [loadedParticipantKey, setLoadedParticipantKey] = useState('')
    const [statsParticipantKey, setStatsParticipantKey] = useState('')
    const [retryToken, setRetryToken] = useState(0)
    const rosterLoadSeqRef = useRef(0)
    const statsLoadSeqRef = useRef(0)

    const participantIds = composerState.participantOrder
    const selectedParticipantIds = useMemo(
        () => new Set(participantIds.filter((memberId) => memberId !== myMemberId)),
        [myMemberId, participantIds],
    )
    const selectedParticipantKey = participantIds.join(',')
    const participantViews = useMemo<TradeParticipantView[]>(() => participantIds.map((memberId) => {
        const participant = composerState.participants[memberId]
        const selectedPlayerIds = new Set(Object.keys(participant.playerDestinations))
        const selectedPickIds = new Set(Object.keys(participant.pickDestinations))
        return {
            memberId,
            destinationIds: participantIds.filter((participantId) => participantId !== memberId),
            defaultDestinationId: participant.defaultDestinationId,
            roster: participantRosters[memberId] ?? [],
            picks: participantPicks[memberId] ?? [],
            unavailablePicks: [...selectedPickIds].flatMap((pickId) =>
                participantPicks[memberId]?.some((pick) => pick.pickId === pickId) || !unavailablePicks[pickId] ? [] : [unavailablePicks[pickId]]),
            selectedPlayerIds,
            selectedPickIds,
            playerDestinationIds: Object.fromEntries([...selectedPlayerIds].map((playerId) => [
                playerId,
                resolvedDestination(composerState, memberId, 'player', playerId),
            ])),
            pickDestinationIds: Object.fromEntries([...selectedPickIds].map((pickId) => [
                pickId,
                resolvedDestination(composerState, memberId, 'pick', pickId),
            ])),
            faabInputs: participant.faabInputs,
        }
    }), [composerState, participantIds, participantPicks, participantRosters, unavailablePicks])

    const reset = useCallback(() => {
        rosterLoadSeqRef.current += 1
        statsLoadSeqRef.current += 1
        dispatch({ type: 'reset', actorMemberId: myMemberId })
        setParticipantAssets({ rosters: {}, picks: {} })
        setUnavailablePicks({})
        setUnavailablePickError(null)
        setAvgMap(EMPTY_AVG_MAP)
        setAvgStatsMap(EMPTY_STATS_MAP)
        setRosterError(null)
        setLoadedParticipantKey('')
        setStatsParticipantKey('')
        setRosterLoading(false)
    }, [myMemberId])

    const toggleParticipant = useCallback((memberId: string) => {
        dispatch({
            type: 'toggle-participant',
            memberId,
            actorMemberId: myMemberId,
            availableMemberIds: members.map((member) => member.id),
        })
    }, [members, myMemberId])

    const setParticipantIds = useCallback((participantIds: string[]) => {
        dispatch({ type: 'set-participants', actorMemberId: myMemberId, participantIds })
    }, [myMemberId])

    const toggleParticipantPlayer = useCallback((memberId: string, playerId: string) => {
        dispatch({ type: 'toggle-asset', asset: 'player', memberId, assetId: playerId })
    }, [])

    const toggleParticipantPick = useCallback((memberId: string, pickId: string) => {
        dispatch({ type: 'toggle-asset', asset: 'pick', memberId, assetId: pickId })
    }, [])

    const selectParticipantAsset = useCallback((
        memberId: string,
        asset: 'player' | 'pick',
        assetId: string,
    ) => {
        dispatch({ type: 'select-asset', asset, memberId, assetId })
    }, [])

    const removeParticipantAsset = useCallback((memberId: string, asset: 'player' | 'pick', assetId: string) => {
        dispatch({ type: 'remove-asset', memberId, asset, assetId })
    }, [])

    const setParticipantFaab = useCallback((memberId: string, toMemberId: string, value: string) => {
        dispatch({ type: 'set-faab', memberId, toMemberId, value })
    }, [])

    const prefillFromTrade = useCallback((trade: Trade, actorMemberId = myMemberId) => {
        dispatch({ type: 'prefill', state: multiTeamTradeStateFromTrade(trade, actorMemberId) })
    }, [myMemberId])

    const prefillFromItems = useCallback((participantIds: string[], items: ReturnType<typeof buildMultiTeamTradeItems>) => {
        dispatch({ type: 'prefill', state: multiTeamTradeStateFromItems(myMemberId, participantIds, items) })
    }, [myMemberId])

    const setParticipantDestination = useCallback((memberId: string, toMemberId: string) => {
        dispatch({ type: 'set-default-destination', memberId, toMemberId })
    }, [])

    const setParticipantPlayerDestination = useCallback((memberId: string, playerId: string, toMemberId: string) => {
        dispatch({ type: 'set-asset-destination', asset: 'player', memberId, assetId: playerId, toMemberId })
    }, [])

    const setParticipantPickDestination = useCallback((memberId: string, pickId: string, toMemberId: string) => {
        dispatch({ type: 'set-asset-destination', asset: 'pick', memberId, assetId: pickId, toMemberId })
    }, [])

    const participantName = useCallback((memberId: string): string => {
        if (memberId === myMemberId) return myTeamName
        return members.find((member) => member.id === memberId)?.team_name ?? 'Unnamed'
    }, [members, myMemberId, myTeamName])

    const buildMultiTeamItems = useCallback(
        () => buildMultiTeamTradeItems(composerState, faabEnabled),
        [composerState, faabEnabled],
    )

    const retry = useCallback(() => {
        rosterLoadSeqRef.current += 1
        statsLoadSeqRef.current += 1
        assetsEpoch.current = null
        setRetryToken((value) => value + 1)
    }, [])

    useEffect(() => {
        reset()
    }, [leagueId, myMemberId, reset])

    useEffect(() => {
        const activeParticipants = new Set(participantIds)
        setParticipantAssets((current) => {
            if (Object.keys(current.rosters).every((id) => activeParticipants.has(id)) &&
                Object.keys(current.picks).every((id) => activeParticipants.has(id))) return current
            return {
                rosters: Object.fromEntries(Object.entries(current.rosters).filter(([memberId]) => activeParticipants.has(memberId))),
                picks: Object.fromEntries(Object.entries(current.picks).filter(([memberId]) => activeParticipants.has(memberId))),
            }
        })
    }, [participantIds])

    useEffect(() => {
        const requestId = ++rosterLoadSeqRef.current
        if (!canRead()) return
        const generation = capture()
        if (!enabled || !leagueId || !myMemberId || participantIds[0] !== myMemberId ||
            recipientMemberId && !participantIds.includes(recipientMemberId)) {
            setRosterLoading(false)
            return
        }

        const missingParticipantIds = participantIds.filter((memberId) =>
            assetsEpoch.current !== generation || !(memberId in participantRosters) || !(memberId in participantPicks))
        // A slot change marks every loaded team's picks stale. They are read again in this sequence, so a newer load,
        // retry or participant change supersedes that read, and a change during the first load is read after it.
        const pickOwnerIds = loadedPickRevision.current === pickRevision ? missingParticipantIds : participantIds
        if (pickOwnerIds.length === 0) {
            setLoadedParticipantKey(selectedParticipantKey)
            setRosterLoading(false)
            return
        }
        const slotsOnly = missingParticipantIds.length === 0

        if (!slotsOnly) {
            setRosterLoading(true)
            setRosterError(null)
        }

        async function loadParticipantAssets() {
            try {
                const [rosters, picks] = await Promise.all([
                    slotsOnly ? undefined : getRostersForMembers(missingParticipantIds, leagueId).then(withTradeRosterValues),
                    getPicksForMembers(pickOwnerIds, leagueId, { tradeableOnly: true }),
                ])
                if (rosterLoadSeqRef.current !== requestId || !isCurrent(generation)) return

                const nextRosters = Object.fromEntries(missingParticipantIds.map((memberId) => [
                    memberId,
                    (rosters?.[memberId] ?? []).filter((player) => isTradeableRosterPlayer(player, allowInactiveTrades)),
                ]))
                assetsEpoch.current = generation
                loadedPickRevision.current = pickRevision
                setParticipantAssets((current) => ({
                    rosters: { ...current.rosters, ...nextRosters },
                    picks: { ...current.picks, ...picks },
                }))
                setLoadedParticipantKey(selectedParticipantKey)
                setRosterLoading(false)
            } catch (error) {
                if (rosterLoadSeqRef.current !== requestId || !isCurrent(generation)) return
                // A failed slot refresh leaves picks whose draft may have started looking tradeable, so it holds the offer
                // on the same error and retry as a failed first load. Their revision stays stale for that retry.
                console.error(error)
                setRosterError({ message: getErrorMessage(error) ?? 'Unknown error', pickRevision: slotsOnly ? pickRevision : undefined })
            } finally {
                if (rosterLoadSeqRef.current === requestId && isCurrent(generation)) setRosterLoading(false)
            }
        }

        loadParticipantAssets()
        return () => {
            if (rosterLoadSeqRef.current === requestId) rosterLoadSeqRef.current += 1
        }
    }, [allowInactiveTrades, enabled, leagueId, myMemberId, participantIds, participantPicks, participantRosters, pickRevision, recipientMemberId, retryToken, selectedParticipantKey, canRead, capture, isCurrent, epoch])

    // The daily refresh moves each pick's projected slot and a set draft order gives it a real one; either change marks
    // the loaded picks stale for the load above. Selections are held apart in the composer state and stay as they are.
    useEffect(() => {
        if (!enabled || !leagueId) return
        const stale = deferLeagueRefresh(() => setPickRevision((revision) => revision + 1))
        let registering = true
        const stop = listenForLeagueChanges(leagueId, change => { if (!registering && leaguePickSlotsChanged(change)) stale.trigger() })
        registering = false
        return () => { stop(); stale.cancel() }
    }, [enabled, leagueId])

    const unavailablePickKey = participantIds.flatMap((memberId) => memberId in participantPicks
        ? Object.keys(composerState.participants[memberId]?.pickDestinations ?? {})
            .filter((pickId) => !participantPicks[memberId].some((pick) => pick.pickId === pickId))
        : []).sort().join(',')
    // A selected pick leaves the tradeable lists when its draft starts, or when it is used or moves to another team. It
    // is read by ID, and again on each slot change or retry, so the proposal and its analysis keep its current slot. A
    // failed read holds the offer on the composer's error until one of those reads succeeds.
    useEffect(() => {
        if (!enabled || !leagueId || !unavailablePickKey) {
            setUnavailablePickError(null)
            return
        }
        if (!canRead()) return
        const generation = capture()
        const ticket = unavailablePickScope.latest(() => isCurrent(generation))
        getPicksByIds(unavailablePickKey.split(','), leagueId)
            .then((picks) => ticket.commit(() => {
                setUnavailablePicks(Object.fromEntries(picks.map((pick) => [pick.pickId, pick])))
                setUnavailablePickError(null)
            }))
            .catch((error) => ticket.commit(() => {
                console.error(error)
                setUnavailablePickError(getErrorMessage(error) ?? 'Unknown error')
            }))
        return () => unavailablePickScope.supersede()
    }, [enabled, leagueId, unavailablePickKey, pickRevision, retryToken, canRead, capture, isCurrent, epoch, unavailablePickScope])

    useEffect(() => {
        const requestId = ++statsLoadSeqRef.current
        if (!canRead()) return
        const generation = capture()

        const ownsCompleteSnapshot = assetsEpoch.current === generation && enabled && leagueId && myMemberId &&
            participantIds[0] === myMemberId && loadedParticipantKey === selectedParticipantKey &&
            participantIds.every((memberId) => memberId in participantRosters && memberId in participantPicks)
        if (!ownsCompleteSnapshot) return

        async function loadParticipantStats() {
            try {
                const stats = await getRosterStatsMaps(
                    participantIds.flatMap((memberId) =>
                        (participantRosters[memberId] ?? []).map((player) => player.players.id)),
                    leagueId,
                )
                if (statsLoadSeqRef.current !== requestId || !isCurrent(generation)) return
                setAvgMap(stats.avgMap)
                setAvgStatsMap(stats.avgStatsMap)
            } catch (error) {
                if (statsLoadSeqRef.current === requestId && isCurrent(generation)) {
                    console.warn('Could not load optional trade player averages.', error)
                }
            } finally {
                if (statsLoadSeqRef.current === requestId && isCurrent(generation)) setStatsParticipantKey(selectedParticipantKey)
            }
        }

        void loadParticipantStats()
        return () => {
            if (statsLoadSeqRef.current === requestId) statsLoadSeqRef.current += 1
        }
    }, [enabled, leagueId, loadedParticipantKey, myMemberId, participantIds, participantPicks,
        participantRosters, selectedParticipantKey, canRead, capture, isCurrent, epoch])

    const assetsLoaded = participantIds[0] === myMemberId && loadedParticipantKey === selectedParticipantKey &&
        participantIds.every((memberId) => memberId in participantRosters && memberId in participantPicks)
    const listError = rosterError && (rosterError.pickRevision === undefined || loadedPickRevision.current < rosterError.pickRevision)
        ? rosterError.message : null
    const assetsError = listError ?? unavailablePickError
    const assetsReady = canRead() && assetsEpoch.current === epoch && enabled && !rosterLoading && !assetsError &&
        loadedParticipantKey === selectedParticipantKey &&
        participantIds.every((memberId) => memberId in participantRosters && memberId in participantPicks)
    const selectedAssetsAvailable = assetsReady && participantViews.every((participant) =>
        [...participant.selectedPlayerIds].every((id) => participant.roster.some((row) => row.players.id === id)) &&
        [...participant.selectedPickIds].every((id) => participant.picks.some((pick) => pick.pickId === id)))

    return {
        selectedParticipantIds,
        participantIds,
        participantRosters,
        participantPicks,
        participantViews,
        avgMap,
        avgStatsMap,
        rosterLoading,
        rosterError: assetsError,
        loadedParticipantKey,
        assetsLoaded,
        displayReady: assetsLoaded && statsParticipantKey === selectedParticipantKey,
        assetsReady,
        selectedAssetsAvailable,
        reset,
        prefillFromTrade,
        prefillFromItems,
        retry,
        toggleParticipant,
        setParticipantIds,
        toggleParticipantPlayer,
        toggleParticipantPick,
        selectParticipantAsset,
        removeParticipantAsset,
        setParticipantDestination,
        setParticipantPlayerDestination,
        setParticipantPickDestination,
        setParticipantFaab,
        participantName,
        buildMultiTeamItems,
    }
}
