import { loadBefore, type ParitySuite } from '../gallery'

type Module = typeof import('@/components/league/DraftChips') & typeof import('@/components/league/DraftRuleChips')
    & typeof import('@/components/league/DraftActiveState') & typeof import('@/components/league/DraftSetupPanels')
    & typeof import('@/components/league/MockRoomsPanel')

const files = ['DraftChips', 'DraftRuleChips', 'DraftActiveState', 'DraftSetupPanels', 'MockRoomsPanel'] as const
const noop = () => {}
const phone = { width: 390, height: 1100 }
const draft = (status: string, extra: object = {}) => ({
    id: 'draft', leagueId: 'league', status, draftType: 'snake', isMock: false, currentNominationOrder: 0, nominationOrderMode: 'user_nominated',
    budgetPerTeam: null, scheduledAt: null, roomName: null, createdByMemberId: null, pickTimerSeconds: 60, timerExpiryBehavior: 'auto_pick',
    rounds: 3, startedAt: null, pauseReason: null, pausedAt: null, pausedRemainingSeconds: null, ...extra,
}) as never
const controls = {
    nominationMode: 'user_nominated' as const, onNominationModeChange: noop, draftTimerSeconds: 30, onDraftTimerSecondsChange: noop,
    rookieRounds: 3 as const, onRookieRoundsChange: noop, rookieTimerExpiryBehavior: 'auto_pick' as const, onRookieTimerExpiryBehaviorChange: noop,
}
const room = (id: string, roomStatus: string, extra: object = {}) => ({
    id, leagueId: 'league', draftType: 'auction', status: 'pending', roomStatus, roomName: `Room ${id}`, scheduledAt: '2026-12-26T20:00:00Z',
    startedAt: null, completedAt: null, createdByMemberId: 'creator', creatorTeamName: 'Creator Team', pickTimerSeconds: 30, rounds: null,
    nominationOrderMode: 'user_nominated', timerExpiryBehavior: 'auction_no_bid',
    participants: [{ memberId: 'a', teamName: 'A', joinedAt: '' }], isJoined: true, isCreator: true, ...extra,
}) as never
const rooms = (creating: boolean) => ({
    ...controls, roomName: creating ? 'Friday mock' : '', onRoomNameChange: noop, roomDraftType: 'snake' as const, onRoomDraftTypeChange: noop,
    roomScheduledAt: '', onRoomScheduledAtChange: noop, roomSubmitting: false, draftLoading: false,
    onCreateRoom: async () => undefined, onOpenRoom: noop, onJoinRoom: noop, onLeaveRoom: noop, onStartRoom: noop, onDeleteRoom: noop,
})

const suite: ParitySuite<Module> = {
    before: async () => Object.assign({}, ...await Promise.all(files.map(file => loadBefore(`components/league/${file}`)))) as Module,
    after: async () => Object.assign({}, ...await Promise.all([
        import('@/components/league/DraftChips'), import('@/components/league/DraftRuleChips'), import('@/components/league/DraftActiveState'),
        import('@/components/league/DraftSetupPanels'), import('@/components/league/MockRoomsPanel'),
    ])) as Module,
    cases: [
        { name: 'chips', render: ({ DraftChips, MOCK_ROOM_TYPE_CHIPS }) => <div>
            <DraftChips options={MOCK_ROOM_TYPE_CHIPS} selectedValue="snake" onSelect={noop} groupLabel="Room type" />
            <DraftChips options={MOCK_ROOM_TYPE_CHIPS} selectedValue="auction" onSelect={noop} groupLabel="Room type" compact dense />
        </div> },
        { name: 'timer-auction', render: ({ DraftTimerControl }) => <DraftTimerControl selectedValue={30} onSelect={noop} groupLabel="Timer" /> },
        { name: 'timer-custom', render: ({ DraftTimerControl }) => <DraftTimerControl selectedValue={45} onSelect={noop} groupLabel="Timer" compact /> },
        { name: 'timer-rookie', render: ({ DraftTimerControl }) => <DraftTimerControl selectedValue={7200} onSelect={noop} groupLabel="Pick duration" rookie /> },
        { name: 'timer-invalid', render: ({ DraftTimerControl }) => <DraftTimerControl selectedValue={1} onSelect={noop} groupLabel="Timer" /> },
        { name: 'rule-chips', render: ({ DraftRuleChips }) => <div>
            <DraftRuleChips auction {...controls} />
            <DraftRuleChips auction={false} mock {...controls} />
        </div> },
        { name: 'active-entries', render: ({ ActiveDraftEntry, ActiveDraftErrorNotice }) => <div>
            <ActiveDraftErrorNotice activeDraftError="Could not load the draft." onRetryActiveDraft={noop} />
            <ActiveDraftEntry activeDraft={draft('in_progress')} activeDraftLoading={false} leagueStatus="drafting" isCommissioner={false} draftLoading={false} onJoinDraft={noop} onReseedRookiePicks={noop} />
            <ActiveDraftEntry activeDraft={draft('completed', { draftType: 'auction' })} activeDraftLoading={false} leagueStatus="drafting" isCommissioner draftLoading onJoinDraft={noop} onReseedRookiePicks={noop} />
            <ActiveDraftEntry activeDraft={null} activeDraftLoading={false} leagueStatus="offseason" isCommissioner draftLoading={false} onJoinDraft={noop} onReseedRookiePicks={noop} />
        </div> },
        { name: 'draft-panel-setup', portal: phone, render: ({ DraftPanel }) => <DraftPanel {...controls} activeDraft={null} activeDraftLoading={false} currentLeagueStatus="setup"
            isCommissioner draftLoading={false} onRetryActiveDraft={noop} onStartDraft={noop} onStartRookieDraft={noop} onJoinDraft={noop} onReseedRookiePicks={noop}>{null}</DraftPanel> },
        { name: 'draft-panel-rookie', portal: phone, render: ({ DraftPanel }) => <DraftPanel {...controls} activeDraft={null} activeDraftLoading={false} currentLeagueStatus="offseason"
            isCommissioner draftLoading={false} onRetryActiveDraft={noop} onStartDraft={noop} onStartRookieDraft={noop} onJoinDraft={noop} onReseedRookiePicks={noop}>{null}</DraftPanel> },
        { name: 'mock-rooms-empty', portal: phone, render: ({ MockRoomsPanel }) => <MockRoomsPanel {...rooms(false)} rooms={[]} /> },
        { name: 'mock-rooms', portal: phone, render: ({ MockRoomsPanel }) => <MockRoomsPanel {...rooms(false)} rooms={[
            room('1', 'active'), room('2', 'active', { participants: [{ memberId: 'a' }, { memberId: 'b' }] }), room('3', 'live', { isCreator: false }),
            room('4', 'scheduled', { isJoined: false, isCreator: false }), room('5', 'completed'),
        ]} /> },
        { name: 'mock-rooms-embedded', width: 390, render: ({ MockRoomsPanel }) => <MockRoomsPanel {...rooms(false)} embedded rooms={[room('6', 'active', { isCreator: false })]} /> },
    ],
}

export default suite
