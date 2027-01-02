// @vitest-environment happy-dom
import React from 'react'
import { act, render, type RenderResult } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useQuickAdd } from '@/hooks/use-quick-add'
import type { RosterLimits } from '@/lib/roster-capacity'
import { rosterPlayer } from '../helpers/fixtures'
import type { Write } from '@/lib/sending'
import { signInWithQueue } from '../helpers/queued-change'

const mocks = vi.hoisted(() => ({
    toggleIR: vi.fn(),
    dropForResolution: vi.fn(),
    getRoster: vi.fn(),
    dropAndAdd: vi.fn(),
    loadGate: vi.fn(),
    addOrRequestDrop: vi.fn(),
    resolveIR: vi.fn(),
    swap: vi.fn(),
    alert: vi.fn(),
    success: vi.fn(),
    claim: vi.fn(),
}))

vi.mock('@/lib/roster', () => ({ toggleIR: mocks.toggleIR, dropForResolution: mocks.dropForResolution, getRoster: mocks.getRoster, dropAndAddFreeAgent: mocks.dropAndAdd }))
vi.mock('@/lib/roster-add-flow', () => ({
    loadRosterAddGate: mocks.loadGate,
    addFreeAgentOrRequestDrop: mocks.addOrRequestDrop,
    resolveRosterAddIRConflict: mocks.resolveIR,
    swapHealthyIrWithInjured: mocks.swap,
}))
vi.mock('@/lib/alert', () => ({ showAlert: mocks.alert, showSuccess: mocks.success, confirmAction: vi.fn() }))


const WAITS = 'An earlier change is still pending. Try again once it is sent.'
const incoming = { id: 'player-b', display_name: 'Player B' }
const changed = vi.fn()
let renderer: RenderResult | null = null
let latest: ReturnType<typeof useQuickAdd>

const Probe = ({ limits, memberId = 'member', leagueId = 'league' }: { limits: RosterLimits | null; memberId?: string; leagueId?: string }) => {
    latest = useQuickAdd({ memberId, leagueId, limits, onChanged: changed, onClaimInstead: mocks.claim })
    return null
}

async function mount(limits: RosterLimits | null) {
    await act(async () => { renderer = render(React.createElement(Probe, { limits })) })
}

beforeEach(() => {
    vi.resetAllMocks()
    mocks.loadGate.mockResolvedValue({ roster: [], ineligible: [], taxiExitIds: new Set() })
    mocks.addOrRequestDrop.mockResolvedValue({ status: 'added' })
})

afterEach(async () => {
    if (renderer) await act(async () => { renderer?.unmount() })
    renderer = null
})

it('does not move a player to IR or add while limits are unknown', async () => {
    await mount(null)
    const drop = rosterPlayer({ id: 'drop' })
    await act(async () => latest.setDropPickerPlayer(incoming))
    await act(async () => latest.handleMoveToIRAndAdd(drop))

    expect(mocks.toggleIR).not.toHaveBeenCalled()
    expect(mocks.loadGate).not.toHaveBeenCalled()
    expect(mocks.addOrRequestDrop).not.toHaveBeenCalled()
    expect(changed).not.toHaveBeenCalled()
})

it('moves a player to IR and adds once limits are known', async () => {
    await mount({ rosterSize: 20, irSlots: 2, taxiSlots: 0 })
    const drop = rosterPlayer({ id: 'drop' })
    await act(async () => latest.setDropPickerPlayer(incoming))
    await act(async () => latest.handleMoveToIRAndAdd(drop))

    expect(mocks.toggleIR).toHaveBeenCalledExactlyOnceWith('drop', true)
    expect(mocks.loadGate).toHaveBeenCalledOnce()
    expect(mocks.addOrRequestDrop).toHaveBeenCalledOnce()
})

it('closes the picker when its change waits in the queue, and leaves other players usable', async () => {
    const waitInQueue = signInWithQueue()
    await mount({ rosterSize: 20, irSlots: 2, taxiSlots: 0 })
    mocks.toggleIR.mockImplementationOnce(waitInQueue)
    await act(async () => latest.setDropPickerPlayer(incoming))
    await act(async () => latest.handleMoveToIRAndAdd(rosterPlayer({ id: 'drop' })))
    expect([latest.dropPickerPlayer, latest.dropping]).toEqual([null, null])
    expect([latest.isAdding(incoming.id), latest.isAdding('player-c')]).toEqual([true, false])
    // The add would otherwise go by itself whenever the move is sent, so the person is told now and asks again.
    expect(mocks.alert).toHaveBeenCalledExactlyOnceWith('Could not add Player B', WAITS)
    expect(mocks.addOrRequestDrop).not.toHaveBeenCalled()
    mocks.alert.mockClear()

    await act(async () => latest.setDropPickerPlayer(incoming))
    await act(async () => latest.handleMoveToIRAndAdd(rosterPlayer({ id: 'drop' })))
    expect(mocks.toggleIR).toHaveBeenCalledOnce()
    expect(mocks.alert).toHaveBeenCalledExactlyOnceWith('Could not add Player B', WAITS)
    // The waiting move may already make the room that this one is for. A plain add does not make room.
    await act(async () => latest.setDropPickerPlayer({ id: 'player-c', display_name: 'Player C' }))
    await act(async () => latest.handleMoveToIRAndAdd(rosterPlayer({ id: 'other' })))
    expect(mocks.toggleIR).toHaveBeenCalledOnce()
    expect(mocks.alert).toHaveBeenLastCalledWith('Could not add Player C', WAITS)
    await act(async () => latest.handleAddActive())
    expect(mocks.addOrRequestDrop).toHaveBeenCalledOnce()
})

it.each(['drop', 'move to IR', 'activation'])('stops a %s from the roster dialog at the queue, and adds nobody later', async kind => {
    const waitInQueue = signInWithQueue()
    await mount({ rosterSize: 1, irSlots: 2, taxiSlots: 0 })
    const row = rosterPlayer({ id: 'row' })
    const reserve = rosterPlayer({ id: 'reserve', is_on_ir: true })
    const over = { roster: [row, rosterPlayer({ id: 'extra' }), reserve], ineligible: [reserve], taxiExitIds: new Set() }
    mocks.loadGate.mockResolvedValue(over)
    mocks.getRoster.mockResolvedValue(over.roster)
    for (const sends of [mocks.toggleIR, mocks.dropForResolution]) sends.mockImplementation(waitInQueue)
    mocks.resolveIR.mockImplementation(({ write }: { write: Write }) => write(waitInQueue))
    await act(async () => latest.setDropPickerPlayer(incoming))
    await act(async () => latest.handleAddActive())
    expect(latest.irModal?.pendingPlayer).toEqual(incoming)
    await act(async () => { void (kind === 'drop' ? latest.handleResolutionDrop(row) : kind === 'activation' ? latest.handleIRActivate(reserve) : latest.handleResolutionMoveToIR(row)) })
    expect(latest.irModal).toBeNull()
    expect(mocks.alert).toHaveBeenCalledExactlyOnceWith('Could not add Player B', WAITS)
    expect(mocks.addOrRequestDrop).not.toHaveBeenCalled()
})

it('uses limits that arrive after mount for a drop-and-add', async () => {
    await mount(null)
    const drop = rosterPlayer({ id: 'drop' })
    await act(async () => latest.setDropPickerPlayer(incoming))
    await act(async () => latest.handleDropAndAdd(drop))
    expect(mocks.loadGate).not.toHaveBeenCalled()
    expect(mocks.claim).not.toHaveBeenCalled()

    await act(async () => renderer!.rerender(React.createElement(Probe, { limits: { rosterSize: 20, irSlots: 2, taxiSlots: 0 } })))
    await act(async () => latest.handleDropAndAdd(drop))

    expect(mocks.loadGate).toHaveBeenCalledOnce()
    expect(mocks.claim).toHaveBeenCalledExactlyOnceWith(incoming, { dropPlayerId: 'player-a', destination: 'active' })
})

it('stops a drop-and-add when limits go unknown', async () => {
    await mount({ rosterSize: 20, irSlots: 2, taxiSlots: 0 })
    const drop = rosterPlayer({ id: 'drop' })
    await act(async () => latest.setDropPickerPlayer(incoming))
    await act(async () => renderer!.rerender(React.createElement(Probe, { limits: null })))
    await act(async () => latest.handleDropAndAdd(drop))

    expect(mocks.loadGate).not.toHaveBeenCalled()
    expect(mocks.claim).not.toHaveBeenCalled()
})

const LIMITS = { rosterSize: 20, irSlots: 2, taxiSlots: 0 }

function deferred<T>() {
    let resolve!: (value: T) => void
    const promise = new Promise<T>(done => { resolve = done })
    return { promise, resolve }
}

it('does not add when limits change while the roster read is pending', async () => {
    await mount(LIMITS)
    const gate = deferred<{ roster: never[]; ineligible: never[]; taxiExitIds: Set<string> }>()
    mocks.loadGate.mockReturnValueOnce(gate.promise)
    await act(async () => latest.setDropPickerPlayer(incoming))
    let placing!: Promise<void>
    await act(async () => { placing = latest.handleAddActive() })
    await act(async () => renderer!.rerender(React.createElement(Probe, { limits: { ...LIMITS, rosterSize: 21 } })))
    await act(async () => { gate.resolve({ roster: [], ineligible: [], taxiExitIds: new Set() }); await placing })

    expect(mocks.addOrRequestDrop).not.toHaveBeenCalled()
    expect(mocks.alert).toHaveBeenCalledWith('Roster settings changed', expect.any(String))
})

it.each([{ ...LIMITS }, null])('adds once when limits become %o, which is no change, while the roster read is pending', async next => {
    await mount(LIMITS)
    const gate = deferred<{ roster: never[]; ineligible: never[]; taxiExitIds: Set<string> }>()
    mocks.loadGate.mockReturnValueOnce(gate.promise)
    await act(async () => latest.setDropPickerPlayer(incoming))
    let placing!: Promise<void>
    await act(async () => { placing = latest.handleAddActive() })
    await act(async () => renderer!.rerender(React.createElement(Probe, { limits: next })))
    await act(async () => { gate.resolve({ roster: [], ineligible: [], taxiExitIds: new Set() }); await placing })

    expect(mocks.addOrRequestDrop).toHaveBeenCalledOnce()
    expect(mocks.alert).not.toHaveBeenCalled()
})

it('hands off a drop-and-add when limits load again while the roster read is pending', async () => {
    await mount(LIMITS)
    const gate = deferred<{ roster: never[]; ineligible: never[]; taxiExitIds: Set<string> }>()
    mocks.loadGate.mockReturnValueOnce(gate.promise)
    await act(async () => latest.setDropPickerPlayer(incoming))
    let dropping!: Promise<void>
    await act(async () => { dropping = latest.handleDropAndAdd(rosterPlayer({ id: 'drop' })) })
    await act(async () => renderer!.rerender(React.createElement(Probe, { limits: null })))
    await act(async () => { gate.resolve({ roster: [], ineligible: [], taxiExitIds: new Set() }); await dropping })

    expect(mocks.claim).toHaveBeenCalledExactlyOnceWith(incoming, { dropPlayerId: 'player-a', destination: 'active' })
})

function openResolution(limits = LIMITS, active: ReturnType<typeof rosterPlayer>[] = []) {
    const injured = rosterPlayer({ id: 'injured', is_on_ir: true })
    const roster = [injured, ...active]
    mocks.getRoster.mockResolvedValue(roster)
    latest.setIrModal({ ineligible: [injured], roster, pendingPlayer: incoming, action: 'add', limits })
    return injured
}

it('drops exactly once from an open resolution modal after limits disappear, then stops', async () => {
    await mount(LIMITS)
    let injured!: ReturnType<typeof rosterPlayer>
    await act(async () => { injured = openResolution() })
    await act(async () => renderer!.rerender(React.createElement(Probe, { limits: null })))
    const drop = deferred<void>()
    mocks.dropForResolution.mockReturnValueOnce(drop.promise)
    let first!: Promise<void>
    await act(async () => { first = latest.handleResolutionDrop(injured); void latest.handleResolutionDrop(injured) })
    await act(async () => { drop.resolve(); await first })

    expect(mocks.dropForResolution).toHaveBeenCalledExactlyOnceWith('member', 'league', injured)
    expect(mocks.loadGate).not.toHaveBeenCalled()
    expect(mocks.addOrRequestDrop).not.toHaveBeenCalled()
    expect(latest.irModal).toBeNull()
    expect(changed).toHaveBeenCalledOnce()
    expect(mocks.alert).toHaveBeenCalledWith('Roster settings loading', expect.any(String))
})

it('stops the pickup when limits change while a resolution drop is pending', async () => {
    await mount(LIMITS)
    let injured!: ReturnType<typeof rosterPlayer>
    await act(async () => { injured = openResolution() })
    const drop = deferred<void>()
    mocks.dropForResolution.mockReturnValueOnce(drop.promise)
    let pending!: Promise<void>
    await act(async () => { pending = latest.handleResolutionDrop(injured) })
    await act(async () => renderer!.rerender(React.createElement(Probe, { limits: { ...LIMITS, rosterSize: 21 } })))
    await act(async () => { drop.resolve(); await pending })

    expect(mocks.dropForResolution).toHaveBeenCalledOnce()
    expect(mocks.loadGate).not.toHaveBeenCalled()
    expect(mocks.addOrRequestDrop).not.toHaveBeenCalled()
    expect(mocks.alert).toHaveBeenCalledWith('Roster settings changed', expect.any(String))
})

it('drops and continues the pickup from an open resolution modal when limits are known', async () => {
    await mount(LIMITS)
    let injured!: ReturnType<typeof rosterPlayer>
    await act(async () => { injured = openResolution() })
    await act(async () => latest.handleResolutionDrop(injured))

    expect(mocks.dropForResolution).toHaveBeenCalledExactlyOnceWith('member', 'league', injured)
    expect(mocks.loadGate).toHaveBeenCalledOnce()
    expect(mocks.addOrRequestDrop).toHaveBeenCalledOnce()
})

it('does not move to IR from an open resolution modal while limits are unknown', async () => {
    await mount(LIMITS)
    let injured!: ReturnType<typeof rosterPlayer>
    await act(async () => { injured = openResolution() })
    await act(async () => renderer!.rerender(React.createElement(Probe, { limits: null })))
    await act(async () => latest.handleResolutionMoveToIR(injured))

    expect(mocks.toggleIR).not.toHaveBeenCalled()
    expect(mocks.alert).toHaveBeenCalledWith('Roster settings loading', expect.any(String))
})

const compound = ['activate', 'drop-and-activate', 'swap'] as const
const resolveWith = (action: typeof compound[number], injured: ReturnType<typeof rosterPlayer>) => act(async () => {
    if (action === 'activate') await latest.handleIRActivate(injured)
    else if (action === 'drop-and-activate') await latest.handleDropAndIRActivate(rosterPlayer({ id: 'drop' }), injured)
    else await latest.handleSwapWithInjured(rosterPlayer({ id: 'ir', is_on_ir: true }), injured)
})

it.each(compound)('does not write a compound %s after limits change while the resolution sheet is open', async action => {
    await mount(LIMITS)
    let injured!: ReturnType<typeof rosterPlayer>
    await act(async () => { injured = openResolution() })
    await act(async () => renderer!.rerender(React.createElement(Probe, { limits: { ...LIMITS, rosterSize: 21 } })))
    await resolveWith(action, injured)

    expect(mocks.resolveIR).not.toHaveBeenCalled()
    expect(mocks.swap).not.toHaveBeenCalled()
    expect(mocks.alert).toHaveBeenCalledWith('Roster settings changed', expect.any(String))
    expect(latest.irModal).toBeNull()
})

it.each(compound)('writes a compound %s once while limits load again, then says the pickup must wait for them', async action => {
    const limits = { ...LIMITS, rosterSize: 1 }
    for (const write of [mocks.resolveIR, mocks.swap]) write.mockResolvedValue({ status: 'resolved', roster: [], remaining: [] })
    await mount(limits)
    let injured!: ReturnType<typeof rosterPlayer>
    await act(async () => { injured = openResolution(limits, [rosterPlayer({ id: 'drop' })]) })
    await act(async () => renderer!.rerender(React.createElement(Probe, { limits: null })))
    await resolveWith(action, injured)

    expect(action === 'swap' ? mocks.swap : mocks.resolveIR).toHaveBeenCalledOnce()
    expect(mocks.addOrRequestDrop).not.toHaveBeenCalled()
    expect(changed).toHaveBeenCalledOnce()
    expect(mocks.alert).toHaveBeenCalledExactlyOnceWith('Roster settings loading', expect.any(String))
    expect(latest.irModal).toBeNull()
})

it.each(compound)('alerts and closes when %s is chosen after limits load from an unknown-limit sheet', async action => {
    await mount(null)
    const injured = rosterPlayer({ id: 'injured', is_on_ir: true })
    await act(async () => latest.setIrModal({ ineligible: [injured], roster: [injured], pendingPlayer: incoming, action: 'add', limits: null }))
    await act(async () => renderer!.rerender(React.createElement(Probe, { limits: LIMITS })))
    await resolveWith(action, injured)

    expect(mocks.resolveIR).not.toHaveBeenCalled()
    expect(mocks.swap).not.toHaveBeenCalled()
    expect(mocks.alert).toHaveBeenCalledWith('Roster settings changed', expect.any(String))
    expect(latest.irModal).toBeNull()
})

it.each([
    ['activate', 'team', { memberId: 'synthetic-team-b', leagueId: 'league' }],
    ['drop-and-activate', 'league', { memberId: 'synthetic-team-c', leagueId: 'synthetic-league-2' }],
    ['swap', 'team', { memberId: 'synthetic-team-b', leagueId: 'league' }],
] as const)('synthetic roster: the %s guard turns stale after the manager selects another %s', async (action, _kind, team) => {
    const limits = { ...LIMITS, rosterSize: 1 }
    const drop = rosterPlayer({ id: 'drop', players: { ...rosterPlayer().players, id: 'player-to-drop' } })
    await mount(limits)
    let injured!: ReturnType<typeof rosterPlayer>
    await act(async () => { injured = openResolution(limits, [drop]) })
    let stillValid: (() => boolean) | undefined
    const lock = deferred<void>()
    const capture = async (args: { stillValid?: () => boolean }) => {
        stillValid = args.stillValid
        await lock.promise
        return { status: 'stale' }
    }
    mocks.resolveIR.mockImplementation(capture)
    mocks.swap.mockImplementation(capture)
    let pending!: Promise<unknown>
    await act(async () => {
        if (action === 'activate') pending = latest.handleIRActivate(injured)
        else if (action === 'drop-and-activate') pending = latest.handleDropAndIRActivate(drop, injured)
        else pending = latest.handleSwapWithInjured(rosterPlayer({ id: 'ir', is_on_ir: true }), injured)
    })
    expect(stillValid?.()).toBe(true)
    await act(async () => renderer!.rerender(React.createElement(Probe, { limits, ...team })))
    mocks.alert.mockClear()
    expect(stillValid?.()).toBe(false)
    await act(async () => { lock.resolve(); await pending })
    expect(mocks.alert).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^Could not /), 'You switched leagues before it was sent.')
})
