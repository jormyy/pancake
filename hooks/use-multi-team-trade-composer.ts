import { useDraftActivity as useModalActivity } from '@/components/league/draft-room/useDraftActivity'
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import { getRostersForMembers, type RosterPlayer } from '@/lib/roster'
import { EMPTY_AVG_MAP, EMPTY_STATS_MAP, getRosterStatsMaps } from '@/lib/roster-stats'
import { getPicksForMembers, type Trade, type TradePickItem } from '@/lib/trades'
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
    const loadedPickOwners = useRef<string[]>([])
    loadedPickOwners.current = Object.keys(participantPicks)
    const pickRefreshScope = useScope(leagueId, myMemberId)
    const [avgMap, setAvgMap] = useState(EMPTY_AVG_MAP)
    const [avgStatsMap, setAvgStatsMap] = useState(EMPTY_STATS_MAP)
    const [rosterLoading, setRosterLoading] = useState(false)
    const [rosterError, setRosterError] = useState<string | null>(null)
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
    }), [composerState, participantIds, participantPicks, participantRosters])

    const reset = useCallback(() => {
        rosterLoadSeqRef.current += 1
        statsLoadSeqRef.current += 1
        dispatch({ type: 'reset', actorMemberId: myMemberId })
        setParticipantAssets({ rosters: {}, picks: {} })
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
        if (missingParticipantIds.length === 0) {
            setLoadedParticipantKey(selectedParticipantKey)
            setRosterLoading(false)
            return
        }

        setRosterLoading(true)
        setRosterError(null)

        async function loadParticipantAssets() {
            try {
                const [rosters, picks] = await Promise.all([
                    getRostersForMembers(missingParticipantIds, leagueId).then(withTradeRosterValues),
                    getPicksForMembers(missingParticipantIds, leagueId, { tradeableOnly: true }),
                ])
                if (rosterLoadSeqRef.current !== requestId || !isCurrent(generation)) return

                const nextRosters = Object.fromEntries(missingParticipantIds.map((memberId) => [
                    memberId,
                    (rosters[memberId] ?? []).filter((player) => isTradeableRosterPlayer(player, allowInactiveTrades)),
                ]))
                assetsEpoch.current = generation
                setParticipantAssets((current) => ({
                    rosters: { ...current.rosters, ...nextRosters },
                    picks: { ...current.picks, ...picks },
                }))
                setLoadedParticipantKey(selectedParticipantKey)
                setRosterLoading(false)
            } catch (error) {
                if (rosterLoadSeqRef.current !== requestId || !isCurrent(generation)) return
                console.error(error)
                setRosterError(getErrorMessage(error) ?? 'Unknown error')
            } finally {
                if (rosterLoadSeqRef.current === requestId && isCurrent(generation)) setRosterLoading(false)
            }
        }

        loadParticipantAssets()
        return () => {
            if (rosterLoadSeqRef.current === requestId) rosterLoadSeqRef.current += 1
        }
    }, [allowInactiveTrades, enabled, leagueId, myMemberId, participantIds, participantPicks, participantRosters, recipientMemberId, retryToken, selectedParticipantKey, canRead, capture, isCurrent, epoch])

    // The daily refresh moves each pick's projected slot and a set draft order gives it a real one, so loaded picks are
    // read again on those changes. Selections are held apart in the composer state and stay as they are.
    useEffect(() => {
        if (!enabled || !leagueId) return
        const reload = deferLeagueRefresh(async () => {
            const owners = loadedPickOwners.current
            if (!owners.length || !canRead()) return
            const generation = capture()
            const ticket = pickRefreshScope.latest(() => isCurrent(generation))
            const picks = await getPicksForMembers(owners, leagueId, { tradeableOnly: true })
            ticket.commit(() => setParticipantAssets(current => ({ ...current, picks: Object.fromEntries(Object.entries(current.picks)
                .map(([memberId, held]) => [memberId, picks[memberId] ?? held])) })))
        })
        let registering = true
        const stop = listenForLeagueChanges(leagueId, change => { if (!registering && leaguePickSlotsChanged(change)) reload.trigger() })
        registering = false
        return () => { stop(); reload.cancel() }
    }, [enabled, leagueId, canRead, capture, isCurrent, pickRefreshScope])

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
    const assetsReady = canRead() && assetsEpoch.current === epoch && enabled && !rosterLoading && !rosterError &&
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
        rosterError,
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
