import { useLeagueTimezone } from '@/hooks/use-league-timezone'
import { formatLeagueDateTime, leagueTimezoneLabel } from '@/lib/timezone'
import { Badge } from '@/components/ui/Badge'
import { useEffect, useState, type ReactNode } from 'react'
import { useUnsentFormUpdate } from '@/hooks/use-unsent-form-update'
import { getMockDraftRoomStatus } from '@/lib/mockDraftRooms'
import { ScreenStatusScrollView as ScrollView } from '@/components/ui/ScreenStatusOverlay'
import type {
    MockDraftRoom,
    MockDraftRoomKind,
    MockDraftRoomStatus,
} from '@/lib/mockDraftRooms'
import { colors, spacing } from '@/constants/tokens'
import { cx } from '@/lib/cx'
import { domStyle } from '@/lib/dom-style'
import { TextField } from '@/components/ui/TextField'
import { countLabel } from '@/lib/format'
import {
    DraftChips,
    DraftTimerControl,
    MOCK_ROOM_TYPE_CHIPS,
    mockRoomTypeChipLabel,
    type DraftControlProps,
} from '@/components/league/DraftChips'
import { DraftRuleChips } from '@/components/league/DraftRuleChips'
import panelStyles from '@/components/league/draftPanel.module.css'
import { PANEL_SCROLL, PANEL_SCROLL_COMPACT_LANDSCAPE } from '@/components/league/draftPanelScroll'
import styles from './MockRoomsPanel.module.css'
import { useWebViewport } from '@/hooks/use-web-viewport'
import { Button, usePageMetrics } from '@/components/ui'

const ROOM_STATUS_LABELS: Record<MockDraftRoomStatus, string> = {
    active: 'Active',
    scheduled: 'Scheduled',
    live: 'Live',
    completed: 'Completed',
}

function formatRoomTime(value: string | null, timezone: string): string {
    return value ? formatLeagueDateTime(value, timezone) : 'Now'
}

function roomTypeLabel(type: MockDraftRoomKind) {
    return type === 'snake' ? 'Rookie' : 'Auction'
}

function roomSectionAccessibilityLabel(status: MockDraftRoomStatus, count: number) {
    return `${ROOM_STATUS_LABELS[status]} mock rooms, ${countLabel(count, 'room')}`
}

function roomCardAccessibilityLabel(room: MockDraftRoom, timezone: string) {
    const startBlockedCopy = roomStartBlockedCopy(room)
    const parts = [
        room.roomName,
        `${ROOM_STATUS_LABELS[room.roomStatus]} ${roomTypeLabel(room.draftType)} mock room`,
        `starts ${formatRoomTime(room.scheduledAt, timezone)}`,
        `creator ${room.creatorTeamName}`,
        `${room.participants.length} joined`,
    ]
    if (startBlockedCopy) parts.push(`${startBlockedCopy.toLowerCase()} to start`)
    return parts.join(', ')
}

function roomStartBlockedCopy(room: MockDraftRoom) {
    if (!room.isCreator || room.roomStatus !== 'active') return null
    const missing = Math.max(0, 2 - room.participants.length)
    if (missing === 0) return null
    return `Needs ${missing} more joined ${missing === 1 ? 'team' : 'teams'}`
}

function PanelButton({ label, onPress, disabled, primary = false, singleLine = false, className, children }: {
    label: string
    singleLine?: boolean
    onPress: () => void
    disabled: boolean
    primary?: boolean
    className?: string
    children: ReactNode
}) {
    return (
        <button type="button" className={cx(primary ? panelStyles.draftButton : panelStyles.secondaryDraftButton, className)}
            onClick={onPress} disabled={disabled} aria-label={label}>
            <span className={cx(primary ? panelStyles.draftButtonText : panelStyles.secondaryDraftButtonText, singleLine && styles.oneLine)}>{children}</span>
        </button>
    )
}

function RoomAction({
    room,
    draftLoading,
    onOpen,
    onJoin,
    onLeave,
    onStart,
}: {
    room: MockDraftRoom
    draftLoading: boolean
    onOpen: (draftId: string, draftType: string) => void
    onJoin: (room: MockDraftRoom) => void
    onLeave: (room: MockDraftRoom) => void
    onStart: (room: MockDraftRoom) => void
}) {
    const roomName = room.roomName
    if (room.roomStatus === 'live' || room.roomStatus === 'completed') {
        const actionLabel = room.roomStatus === 'live' ? `Enter ${roomName}` : `View ${roomName}`
        return (
            <PanelButton label={actionLabel} onPress={() => onOpen(room.id, room.draftType)} disabled={draftLoading}>
                {room.roomStatus === 'live' ? 'Enter Room' : 'View Room'}
            </PanelButton>
        )
    }
    if (!room.isJoined) {
        const actionLabel = `Join ${roomName}`
        return (
            <PanelButton label={actionLabel} onPress={() => onJoin(room)} disabled={draftLoading}>
                Join Room
            </PanelButton>
        )
    }
    if (room.isCreator && room.roomStatus === 'active') {
        const startBlockedCopy = roomStartBlockedCopy(room)
        const canStart = !startBlockedCopy
        const actionLabel = draftLoading && canStart
            ? `Starting ${roomName}`
            : startBlockedCopy
              ? `Start ${roomName} unavailable. ${startBlockedCopy}.`
              : `Start ${roomName}`
        const missing = Math.max(0, 2 - room.participants.length)
        const buttonText = draftLoading && canStart
            ? 'Starting...'
            : startBlockedCopy
              ? `Needs ${missing} ${missing === 1 ? 'Team' : 'Teams'}`
              : 'Start Room'
        return (
            <PanelButton label={actionLabel} onPress={() => onStart(room)} disabled={draftLoading || !canStart} primary={canStart} singleLine className={cx(styles.startButton, (draftLoading || !canStart) && styles.disabled)}>
                {buttonText}
            </PanelButton>
        )
    }
    if (!room.isCreator) {
        const actionLabel = `Leave ${roomName}`
        return (
            <PanelButton label={actionLabel} onPress={() => onLeave(room)} disabled={draftLoading}>
                Leave Room
            </PanelButton>
        )
    }
    return null
}

function RoomCard({
    room,
    draftLoading,
    compact,
    onOpen,
    onJoin,
    onLeave,
    onStart,
    onDelete,
}: {
    room: MockDraftRoom
    draftLoading: boolean
    compact?: boolean
    onOpen: (draftId: string, draftType: string) => void
    onJoin: (room: MockDraftRoom) => void
    onLeave: (room: MockDraftRoom) => void
    onStart: (room: MockDraftRoom) => void
    onDelete: (room: MockDraftRoom) => void
}) {
    const timezone = useLeagueTimezone()

    const deletable = room.isCreator && room.roomStatus !== 'live'
    const action = (
        <div className={styles.roomActionRow}>
            <RoomAction
                room={room}
                draftLoading={draftLoading}
                onOpen={onOpen}
                onJoin={onJoin}
                onLeave={onLeave}
                onStart={onStart}
            />
            {deletable ? (
                <PanelButton label={`Delete ${room.roomName}`} onPress={() => onDelete(room)} disabled={draftLoading}>
                    Delete
                </PanelButton>
            ) : null}
        </div>
    )

    return (
        <div className={compact ? styles.roomCardCompact : styles.roomCard} role="listitem" aria-label={roomCardAccessibilityLabel(room, timezone)}>
            <div className={compact ? styles.roomCardTopCompact : styles.roomCardTop}>
                <div className={styles.roomTitleWrap}>
                    <span className={styles.roomTitle}>{room.roomName}</span>
                    {compact ? null : (
                        <span className={styles.roomMeta}>
                            {room.draftType === 'snake' ? 'Rookie' : 'Auction'} - {formatRoomTime(room.scheduledAt, timezone)}
                        </span>
                    )}
                </div>
                {compact ? <div className={styles.roomCompactActionWrap}>{action}</div> : (
                    <Badge size="outlined" variant="solid" color={colors.bgSubtle} textColor={colors.textSecondary} label={ROOM_STATUS_LABELS[room.roomStatus]} />
                )}
            </div>
            {compact ? null : (
                <span className={styles.roomMeta}>
                    Creator: {room.creatorTeamName} · {room.participants.length} joined
                </span>
            )}
            {compact ? null : action}
        </div>
    )
}

function MockRoomsEmptyState({ compact }: { compact: boolean }) {
    const title = 'No mock rooms yet.'
    const fullBody = 'Create an auction or rookie room for managers to join before starting a mock draft.'
    const accessibilityLabel = `${title} ${fullBody}`

    return (
        <div className={compact ? styles.emptyStateCompact : styles.emptyState} role="status" aria-label={accessibilityLabel} aria-live="polite">
            <span className={compact ? styles.emptyTitleCompact : styles.emptyTitle}>{title}</span>
        </div>
    )
}

export function MockRoomsPanel({
    embedded = false,
    roomName,
    onRoomNameChange,
    roomDraftType,
    onRoomDraftTypeChange,
    roomScheduledAt,
    onRoomScheduledAtChange,
    roomSubmitting,
    draftLoading,
    rooms,
    nominationMode,
    onNominationModeChange,
    draftTimerSeconds,
    onDraftTimerSecondsChange,
    rookieRounds,
    onRookieRoundsChange,
    rookieTimerExpiryBehavior,
    onRookieTimerExpiryBehaviorChange,
    onCreateRoom,
    onOpenRoom,
    onJoinRoom,
    onLeaveRoom,
    onStartRoom,
    onDeleteRoom,
}: DraftControlProps & {
    embedded?: boolean
    roomName: string
    onRoomNameChange: (value: string) => void
    roomDraftType: MockDraftRoomKind
    onRoomDraftTypeChange: (value: MockDraftRoomKind) => void
    roomScheduledAt: string
    onRoomScheduledAtChange: (value: string) => void
    roomSubmitting: boolean
    draftLoading: boolean
    rooms: MockDraftRoom[]
    onCreateRoom: () => Promise<boolean | undefined>
    onOpenRoom: (draftId: string, draftType: string) => void
    onJoinRoom: (room: MockDraftRoom) => void
    onLeaveRoom: (room: MockDraftRoom) => void
    onStartRoom: (room: MockDraftRoom) => void
    onDeleteRoom: (room: MockDraftRoom) => void
}) {
    const timezone = useLeagueTimezone()
    const { viewportHeight } = useWebViewport()
    const { padX } = usePageMetrics()
    const compactComposer = viewportHeight < 500
    const [creating, setCreating] = useState(false)
    const [initialInput, setInitialInput] = useState('')
    const input = JSON.stringify([roomName, roomDraftType, roomScheduledAt, nominationMode, draftTimerSeconds, rookieRounds, rookieTimerExpiryBehavior])
    useUnsentFormUpdate(creating && input !== initialInput, 'mock room form')
    const [now, setNow] = useState(Date.now)
    const renderTime = Math.max(now, Date.now())
    const currentRooms = rooms.map((room) => ({ ...room, roomStatus: getMockDraftRoomStatus(room, renderTime) }))
    useEffect(() => {
        const currentTime = Date.now()
        const nextStart = Math.min(...rooms
            .filter((room) => getMockDraftRoomStatus(room, now) === 'scheduled')
            .map((room) => Date.parse(room.scheduledAt!)))
        if (!Number.isFinite(nextStart)) return
        const timer = setTimeout(() => setNow(Date.now()), Math.min(Math.max(0, nextStart - currentTime), 2_147_483_647))
        return () => clearTimeout(timer)
    }, [now, rooms])
    const statuses: MockDraftRoomStatus[] = ['live', 'active', 'scheduled', 'completed']

    const createButton = (
        <PanelButton label="Create mock draft room" onPress={async () => { if (await onCreateRoom()) setCreating(false) }} disabled={roomSubmitting} primary>
            Create Room
        </PanelButton>
    )

    const roomSections = () => statuses.map((status) => {
        const statusRooms = currentRooms.filter((room) => room.roomStatus === status)
        if (statusRooms.length === 0) return null
        return (
            <div key={status} className={styles.roomSection}>
                {compactComposer ? null : <span className={styles.sectionLabel} role="heading" aria-level={2}>{ROOM_STATUS_LABELS[status]}</span>}
                <div className={styles.roomList} role="list" aria-label={roomSectionAccessibilityLabel(status, statusRooms.length)}>
                    {statusRooms.map((room) => (
                        <RoomCard
                            key={room.id}
                            room={room}
                            draftLoading={draftLoading}
                            compact={compactComposer}
                            onOpen={onOpenRoom}
                            onJoin={onJoinRoom}
                            onLeave={onLeaveRoom}
                            onStart={onStartRoom}
                            onDelete={onDeleteRoom}
                        />
                    ))}
                </div>
            </div>
        )
    })

    const panelContent = (
        <>
            <div className={styles.mockHeader}>
                <span className={panelStyles.panelTitle}>Mock rooms</span>
                <Button
                    title={creating ? 'Cancel' : 'New mock room'}
                    variant="outline"
                    size="sm"
                    disabled={roomSubmitting}
                    onPress={() => { setInitialInput(input); setCreating(!creating) }}
                />
            </div>
            {creating ? <div className={cx(panelStyles.panelCard, compactComposer && panelStyles.panelCardCompact)}>
                <TextField
                    className={styles.textInput}
                    value={roomName}
                    onChangeText={onRoomNameChange}
                    placeholder="Room name"
                    placeholderTextColor={colors.inputPlaceholder}
                    accessibilityLabel="Mock room name"
                />
                <span className={panelStyles.nominationModeLabel}>Room type</span>
                <DraftChips
                    options={MOCK_ROOM_TYPE_CHIPS}
                    selectedValue={roomDraftType}
                    onSelect={onRoomDraftTypeChange}
                    groupLabel="Mock room type"
                    accessibilityLabelForOption={mockRoomTypeChipLabel}
                />
                <span className={panelStyles.nominationModeLabel}>Starts</span>
                <TextField
                    className={styles.textInput}
                    value={roomScheduledAt}
                    onChangeText={onRoomScheduledAtChange}
                    placeholder={`YYYY-MM-DD HH:mm (${leagueTimezoneLabel(timezone)})`}
                    placeholderTextColor={colors.inputPlaceholder}
                    autoCapitalize="none"
                    accessibilityLabel="Mock room start time"
                />
                <span className={panelStyles.nominationModeLabel}>Timer</span>
                <DraftTimerControl
                    selectedValue={draftTimerSeconds}
                    onSelect={onDraftTimerSecondsChange}
                    groupLabel="Mock draft timer"
                    rookie={roomDraftType === 'snake'}
                />
                <DraftRuleChips auction={roomDraftType === 'auction'} mock
                    nominationMode={nominationMode} onNominationModeChange={onNominationModeChange}
                    rookieRounds={rookieRounds} onRookieRoundsChange={onRookieRoundsChange}
                    rookieTimerExpiryBehavior={rookieTimerExpiryBehavior} onRookieTimerExpiryBehaviorChange={onRookieTimerExpiryBehaviorChange} />
                {createButton}
            </div> : null}
            {rooms.length ? roomSections() : null}
            {rooms.length || creating ? null : <MockRoomsEmptyState compact={compactComposer} />}
        </>
    )

    if (embedded) return <div className={styles.embedded}>{panelContent}</div>

    return (
        <ScrollView contentContainerStyle={compactComposer ? undefined : [PANEL_SCROLL, { paddingHorizontal: padX }]}>
            {compactComposer ? (
                <div className={styles.view} style={domStyle([PANEL_SCROLL, { paddingHorizontal: padX }, PANEL_SCROLL_COMPACT_LANDSCAPE, { paddingTop: spacing.xs }])}>
                    {panelContent}
                </div>
            ) : panelContent}
        </ScrollView>
    )
}
