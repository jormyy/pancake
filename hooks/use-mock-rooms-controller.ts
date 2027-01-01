import { useLeagueTimezone } from '@/hooks/use-league-timezone'
import { leagueDateTimeInput, parseLeagueDateTime } from '@/lib/timezone'
import { useEffect, useRef, useState } from 'react'
import { useStartsOverOnReturn } from '@/contexts/kept-tab'
import { useSending } from '@/hooks/use-sending'
import { isSending, type Write } from '@/lib/sending'
import {
    createMockDraftRoom,
    deleteMockDraftRoom,
    getMockDraftRoomStatus,
    joinMockDraftRoom,
    leaveMockDraftRoom,
    startMockDraftRoom,
    type MockDraftRoom,
    type MockDraftRoomKind,
} from '@/lib/mockDraftRooms'
import type { NominationOrderMode, RookieTimerExpiryBehavior } from '@/lib/draft'
import type { DraftTimerOption, RookieRoundOption } from '@/lib/draft-options'
import { showAlert } from '@/lib/alert'
import { decide } from '@/lib/decision'
import { onSessionCachesCleared, sessionGeneration } from '@/lib/session-cache-registry'

// Back can remount League with a pre-start list. A started mock never returns to
// pending, even on reset. Keep only the creator's receipt, not a copy of the list.
let confirmedStarts = new Map<string, string>()
// Replacing the map also invalidates requests already in flight, even on a same-account clear.
onSessionCachesCleared(() => { confirmedStarts = new Map() })

function ownerOf(leagueId: string | undefined, memberId: string | null | undefined) {
    return leagueId && memberId ? `${leagueId}:${memberId}` : null
}

export function forgetFinishedMockRooms(rooms: MockDraftRoom[]) {
    if (!confirmedStarts.size) return
    for (const room of rooms) {
        if (room.status !== 'completed' && room.status !== 'cancelled') continue
        if (confirmedStarts.get(room.id) === ownerOf(room.leagueId, room.createdByMemberId)) confirmedStarts.delete(room.id)
    }
}

export function displayedMockRoomStatus(room: MockDraftRoom, now: number) {
    if (room.status === 'pending' && room.isCreator
        && confirmedStarts.get(room.id) === ownerOf(room.leagueId, room.createdByMemberId)) return 'live'
    return getMockDraftRoomStatus(room, now)
}

type MockRoomControllerOptions = {
    leagueId: string | undefined
    memberId: string | undefined
    refreshRooms: () => Promise<void>
    openDraftRoom: (draftId: string, draftType: string) => void
}

function defaultRoomDateInput(timezone: string): string {
    return leagueDateTimeInput(new Date(Date.now() + 30 * 60_000), timezone)
}

export function useMockRoomsController(options: MockRoomControllerOptions) {
    const timezone = useLeagueTimezone()
    const session = sessionGeneration()
    const ownerKey = ownerOf(options.leagueId, options.memberId)
    const activeOwnerKeyRef = useRef(ownerKey)
    const renderedOwnerKeyRef = useRef(ownerKey)
    const generationRef = useRef(0)
    activeOwnerKeyRef.current = ownerKey
    if (renderedOwnerKeyRef.current !== ownerKey) {
        renderedOwnerKeyRef.current = ownerKey
        generationRef.current += 1
    }
    const { target: changing, run: send } = useSending(ownerKey ? `draft:mock:${ownerKey}` : null, options.refreshRooms)
    useStartsOverOnReturn(changing !== null)
    const [stateOwnerKey, setStateOwnerKey] = useState(ownerKey)
    const [roomName, setRoomName] = useState('')
    const [roomDraftType, setRoomDraftType] = useState<MockDraftRoomKind>('auction')
    const [roomScheduledAt, setRoomScheduledAt] = useState(() => defaultRoomDateInput(timezone))
    const [mockNominationMode, setMockNominationMode] = useState<NominationOrderMode>('user_nominated')
    const [mockDraftTimerSeconds, setMockDraftTimerSeconds] = useState<DraftTimerOption>(60)
    const [mockRookieRounds, setMockRookieRounds] = useState<RookieRoundOption>(3)
    const [mockRookieTimerExpiryBehavior, setMockRookieTimerExpiryBehavior] = useState<RookieTimerExpiryBehavior>('auto_pick')
    const changeRoomDraftType = (kind: MockDraftRoomKind) => {
        setRoomDraftType(kind)
        setMockNominationMode('user_nominated')
        setMockDraftTimerSeconds(kind === 'snake' ? 86400 : 60)
        setMockRookieRounds(3)
        setMockRookieTimerExpiryBehavior('auto_pick')
    }

    useEffect(() => {
        setStateOwnerKey(ownerKey)
        setRoomName('')
        setRoomDraftType('auction')
        setMockNominationMode('user_nominated')
        setMockDraftTimerSeconds(60)
        setMockRookieRounds(3)
        setMockRookieTimerExpiryBehavior('auto_pick')
        setRoomScheduledAt(defaultRoomDateInput(timezone))
        return () => {
            generationRef.current += 1
        }
    }, [ownerKey, timezone])

    const visitOf = () => {
        const generation = generationRef.current
        return () => activeOwnerKeyRef.current === ownerKey && session === sessionGeneration() && generationRef.current === generation
    }

    const handleCreateMockRoom = async () => {
        const { leagueId, memberId } = options
        if (!leagueId || !memberId || stateOwnerKey !== ownerKey || activeOwnerKeyRef.current !== ownerKey) return
        const scheduledAt = parseLeagueDateTime(roomScheduledAt, timezone)?.toISOString()
        if (!scheduledAt) {
            showAlert('Invalid start time', 'Use a date and time like 2026-07-01 19:30.')
            return
        }
        const decision = decide('create room')
        const isCurrent = visitOf()
        let created = false
        await send(decision, 'create', async write => {
            try {
                await write(() => createMockDraftRoom({
                    leagueId,
                    memberId,
                    draftType: roomDraftType,
                    roomName,
                    scheduledAt,
                    nominationOrderMode: mockNominationMode,
                    timerSeconds: mockDraftTimerSeconds,
                    rounds: mockRookieRounds,
                    timerExpiryBehavior: mockRookieTimerExpiryBehavior,
                }))
                if (!isCurrent()) return
                setRoomName('')
                setRoomScheduledAt(defaultRoomDateInput(timezone))
                await options.refreshRooms()
                created = isCurrent()
            } catch (error) {
                decision.fail(error)
            }
        })
        return created
    }

    const runRoomAction = async (
        operation: (isCurrent: () => boolean, write: Write) => Promise<void>,
        change: string,
        room: MockDraftRoom,
    ) => {
        if (activeOwnerKeyRef.current !== ownerKey) return
        const decision = decide(change)
        const isCurrent = visitOf()
        await send(decision, room.id, async write => {
            try {
                await operation(isCurrent, write)
            } catch (error) {
                decision.fail(error)
            }
        })
    }

    const ownsState = stateOwnerKey === ownerKey

    return {
        handleCreateMockRoom,
        handleJoinMockRoom: (room: MockDraftRoom) => runRoomAction(async (isCurrent, write) => {
            const { memberId } = options
            if (!memberId) return
            await write(() => joinMockDraftRoom(room.id, memberId))
            if (isCurrent()) await options.refreshRooms()
        }, 'join room', room),
        handleLeaveMockRoom: (room: MockDraftRoom) => runRoomAction(async (isCurrent, write) => {
            const { memberId } = options
            if (!memberId) return
            await write(() => leaveMockDraftRoom(room.id, memberId))
            if (isCurrent()) await options.refreshRooms()
        }, 'leave room', room),
        handleDeleteMockRoom: (room: MockDraftRoom) => runRoomAction(async (isCurrent, write) => {
            const { memberId } = options
            if (!memberId) return
            const receipts = confirmedStarts
            await write(() => deleteMockDraftRoom(room.id, memberId))
            if (receipts.get(room.id) === ownerKey) receipts.delete(room.id)
            if (isCurrent()) await options.refreshRooms()
        }, 'delete room', room),
        handleStartMockRoom: (room: MockDraftRoom) => runRoomAction(async (isCurrent, write) => {
            const { memberId } = options
            if (!memberId || !ownerKey || !isCurrent() || confirmedStarts.get(room.id) === ownerKey) return
            const receipts = confirmedStarts
            const draft = await write(() => startMockDraftRoom(room.id, memberId))
            if (receipts !== confirmedStarts || session !== sessionGeneration()) return
            if (draft?.id !== room.id || draft.status !== 'in_progress') {
                showAlert('Could not start room')
                return
            }
            // Leaving League cancels navigation, not a successful start in this session.
            receipts.set(room.id, ownerKey)
            if (isCurrent()) options.openDraftRoom(draft.id, room.draftType)
        }, 'start room', room),
        /** What `isSending` reads for one room. */
        sendingRooms: changing,
        roomDraftType: ownsState ? roomDraftType : 'auction',
        roomName: ownsState ? roomName : '',
        roomScheduledAt: ownsState ? roomScheduledAt : '',
        roomSubmitting: isSending(changing, 'create'),
        mockNominationMode,
        setMockNominationMode,
        mockDraftTimerSeconds,
        setMockDraftTimerSeconds,
        mockRookieRounds,
        setMockRookieRounds,
        mockRookieTimerExpiryBehavior,
        setMockRookieTimerExpiryBehavior,
        setRoomDraftType: changeRoomDraftType,
        setRoomName,
        setRoomScheduledAt,
    }
}
