import { beforeEach, expect, it, vi } from 'vitest'
import { loadRosterAddGate, resolveRosterAddIRConflict, swapHealthyIrWithInjured } from '@/lib/roster-add-flow'
import type { RosterPlayer } from '@/lib/roster'
import { rosterPlayer } from '../helpers/fixtures'
import { sendNow } from '@/tests/helpers/sending'

const state = vi.hoisted(() => ({ roster: vi.fn(), activate: vi.fn(), toggleIR: vi.fn(), toggleTaxi: vi.fn(), lock: vi.fn(), taxiExits: vi.fn(), view: vi.fn(), discard: vi.fn(), cached: undefined as unknown }))
vi.mock('@/lib/roster', () => ({
    getRoster: state.roster,
    activateRosterPlayerWithOverflow: state.activate,
    toggleIR: state.toggleIR,
    toggleTaxi: state.toggleTaxi,
    addFreeAgent: vi.fn(),
    getTaxiExitPlayerIds: state.taxiExits,
}))
vi.mock('@/lib/roster-locks', () => ({ getRosterStatusChangeLockMessage: state.lock }))
vi.mock('@/lib/shared/season', () => ({ currentSeasonYear: () => 2026 }))
vi.mock('@/lib/session-cache-registry', () => ({ sessionOwner: () => 'account' }))
vi.mock('@/lib/cache/screen-scope', () => ({ screenScope: () => ({ screen: 'roster', accountId: 'account', leagueId: 'league', memberId: 'member', seasonId: null, params: {} }) }))
vi.mock('@/lib/cache/screen-cache', () => ({ cachedScreenView: () => state.cached, readScreenView: state.view, invalidateScreenView: state.discard }))

const healthyIr = rosterPlayer({ id: 'ir', is_on_ir: true })
const injured = rosterPlayer({ id: 'injured' })
const drop = rosterPlayer({ id: 'drop' })

beforeEach(() => {
    vi.resetAllMocks()
    state.roster.mockResolvedValue([])
    state.lock.mockResolvedValue(null)
    state.cached = undefined
})

it('uses a clean cached roster view without a fresh roster or taxi roundtrip', async () => {
    const roster = [rosterPlayer({ id: 'cached' })]
    state.cached = { dirty: false, value: { roster, taxiExitPlayerIds: ['taxi-out'] } }
    const gate = await loadRosterAddGate('member', 'league', undefined, 20, true)
    expect(gate.roster).toBe(roster)
    expect([...gate.taxiExitIds]).toEqual(['taxi-out'])
    expect(state.roster).not.toHaveBeenCalled()
    expect(state.taxiExits).not.toHaveBeenCalled()
})

it.each([
    ['the saved view is over the limit', 1, false],
    ['a change was just made', 20, true],
] as const)('takes the roster from the server when %s, keeping saved locks', async (_when, rosterSize, afterChange) => {
    const locks = [{ sourceId: 'trade' }] as unknown as RosterPlayer['assetLocks']
    const kept = rosterPlayer({ id: 'kept' })
    state.cached = { dirty: false, value: { roster: [rosterPlayer({ id: 'dropped' }), { ...kept, assetLocks: locks }], taxiExitPlayerIds: [] } }
    state.roster.mockResolvedValue([{ ...kept, is_on_ir: true }])
    const gate = await loadRosterAddGate('member', 'league', undefined, rosterSize, false, afterChange)
    expect(gate.roster).toEqual([{ ...kept, is_on_ir: true, assetLocks: locks }])
})

it('reads the roster when the cached view is dirty', async () => {
    state.cached = { dirty: true, value: { roster: [] } }
    state.roster.mockResolvedValue([rosterPlayer({ id: 'fresh' })])
    const gate = await loadRosterAddGate('member', 'league', undefined, 20)
    expect(gate.roster.map(player => player.players.id)).toEqual(['player-a'])
    expect(state.roster).toHaveBeenCalledExactlyOnceWith('member', 'league')
})

it.each([
    ['keeps', rosterPlayer({ id: 'active' }), 0],
    ['discards', rosterPlayer({ id: 'healthy-on-ir', is_on_ir: true }), 1],
])('takes a claim\'s roster from one server read, and %s that read for the form by whether the roster is legal', async (_label, row, discards) => {
    state.cached = { dirty: true, value: { roster: [] } }
    state.view.mockResolvedValue({ roster: [row], taxiExitIds: ['taxi-out'] })
    const gate = await loadRosterAddGate('member', 'league', undefined, 20, true, false, 'target')
    expect(gate).toMatchObject({ roster: [row], ineligible: discards ? [row] : [], taxiExitIds: new Set(['taxi-out']) })
    expect(state.view).toHaveBeenCalledExactlyOnceWith(expect.anything(), { force: true })
    expect(state.discard).toHaveBeenCalledTimes(discards)
    expect(state.roster).not.toHaveBeenCalled()
    expect(state.taxiExits).not.toHaveBeenCalled()
})

it('does not take a claim\'s roster from the saved form while offline', async () => {
    vi.stubGlobal('navigator', { onLine: false })
    state.cached = { dirty: true, value: { roster: [] } }
    state.roster.mockRejectedValue(new Error('offline'))
    await expect(loadRosterAddGate('member', 'league', undefined, 20, false, false, 'target')).rejects.toThrow('offline')
    expect(state.view).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
})

it('does not write when limits are already stale', async () => {
    const result = await resolveRosterAddIRConflict({ write: sendNow, memberId: 'm', leagueId: 'l', activatePlayer: healthyIr, dropPlayer: drop, stillValid: () => false })
    expect(result).toEqual({ status: 'stale' })
    expect(state.activate).not.toHaveBeenCalled()
    expect(state.toggleIR).not.toHaveBeenCalled()
})

it('does not write when limits change during the lock read', async () => {
    let release!: (value: null) => void
    state.lock.mockReturnValueOnce(new Promise<null>(resolve => { release = resolve }))
    let current = true
    const pending = resolveRosterAddIRConflict({ write: sendNow, memberId: 'm', leagueId: 'l', activatePlayer: healthyIr, dropPlayer: drop, stillValid: () => current })
    current = false
    release(null)
    expect(await pending).toEqual({ status: 'stale' })
    expect(state.activate).not.toHaveBeenCalled()
})

it('writes once when limits hold through the lock read', async () => {
    const result = await resolveRosterAddIRConflict({ write: sendNow, memberId: 'm', leagueId: 'l', activatePlayer: healthyIr, dropPlayer: drop, stillValid: () => true })
    expect(result.status).toBe('resolved')
    expect(state.activate).toHaveBeenCalledExactlyOnceWith('ir', 'ir', 'drop', 'drop')
})

it('does not swap when limits change during the lock read', async () => {
    let release!: (value: null) => void
    state.lock.mockReturnValueOnce(new Promise<null>(resolve => { release = resolve }))
    let current = true
    const pending = swapHealthyIrWithInjured({ write: sendNow, memberId: 'm', leagueId: 'l', healthyIrPlayer: healthyIr, injuredPlayer: injured, stillValid: () => current })
    current = false
    release(null)
    expect(await pending).toEqual({ status: 'stale' })
    expect(state.activate).not.toHaveBeenCalled()
})

it('swaps once when limits hold through the lock read', async () => {
    const result = await swapHealthyIrWithInjured({ write: sendNow, memberId: 'm', leagueId: 'l', healthyIrPlayer: healthyIr, injuredPlayer: injured, stillValid: () => true })
    expect(result.status).toBe('resolved')
    expect(state.activate).toHaveBeenCalledExactlyOnceWith('ir', 'ir', 'injured', 'ir')
})
