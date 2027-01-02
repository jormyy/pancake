// @vitest-environment happy-dom
import React from 'react'
import { act, render, type RenderResult } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useLineupActions } from '@/hooks/use-lineup-actions'
import { forgetSending, sendOne } from '@/lib/sending'

const mocks = vi.hoisted(() => ({ activate: vi.fn(), toIR: vi.fn(), move: vi.fn(), confirm: vi.fn(), today: '2026-10-24' }))
vi.mock('@/lib/lineup', async () => ({ planLineupMove: (await import('@/lib/lineup/movePlan')).planLineupMove, setPlayerSlotMoves: mocks.move }))
vi.mock('@/lib/roster', () => ({ activateRosterPlayerWithLineup: mocks.activate, toggleIR: mocks.toIR }))
vi.mock('@/lib/alert', () => ({ confirmAction: mocks.confirm, showAlert: vi.fn(), showSuccess: vi.fn() }))
vi.mock('@/lib/shared/dates', () => ({ todayET: () => mocks.today }))

const player = (id: string) => ({ rosterPlayerId: id, playerId: `player-${id}`, displayName: id,
    position: 'PG', eligiblePositions: ['PG'], nbaTeam: null, injuryStatus: 'Out', nbaId: null })
let screen: RenderResult
let actions: ReturnType<typeof useLineupActions>
const LIMITS = { roster_size: 1, ir_slots: 2, taxi_slots: 1 }
const ACTIVE = [player('Active')]
const NOBODY: ReturnType<typeof player>[] = []
const Probe = ({ source = 'taxi', full = false, date = '2026-10-24', league = LIMITS, bench = full ? ACTIVE : NOBODY }: { bench?: ReturnType<typeof player>[]; source?: 'ir' | 'taxi'; full?: boolean; date?: string; league?: { roster_size?: number; ir_slots?: number; taxi_slots?: number } | null }) => {
    const lineup = React.useMemo(() => ({ starters: [{ slotType: 'PG', player: null }],
        bench, ir: source === 'ir' ? [player('Reserve')] : [],
        taxi: source === 'taxi' ? [player('Reserve')] : [] }), [source, bench])
    actions = useLineupActions({ actionContext: { memberId: 'member', leagueId: 'league', seasonId: 'season', weekNumber: 1, seasonYear: 2026 },
        myLineup: lineup, league, selectedDate: date, startedTeams: new Set(), reloadLineup: async () => {} })
    return null
}
beforeEach(() => { vi.clearAllMocks(); mocks.today = '2026-10-24'; mocks.activate.mockResolvedValue(undefined) })
afterEach(async () => { await act(async () => screen?.unmount()) })
const chooseActivation = async (source: 'ir' | 'taxi') => {
    await act(async () => { await actions.handleTap({ kind: source, index: 0 }) })
    await act(async () => { await actions.handleTap({ kind: 'starter', index: 0 }) })
}

it('asks before a taxi activation and writes only after confirmation', async () => {
    await act(async () => { screen = render(React.createElement(Probe)) })
    await chooseActivation('taxi')
    expect(mocks.activate).not.toHaveBeenCalled()
    expect(mocks.move).not.toHaveBeenCalled()
    expect(mocks.confirm).toHaveBeenCalledWith('Activate from Taxi?', expect.stringContaining('cannot return to your team’s taxi'), expect.any(Function), 'Confirm', true)
    await act(async () => mocks.confirm.mock.calls[0][2]())
    expect(mocks.activate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ activateRosterPlayerId: 'Reserve', activateSource: 'taxi', slotType: 'PG' }))
})

it.each(['ir', 'taxi'] as const)('asks before dropping for a full %s activation', async source => {
    await act(async () => { screen = render(React.createElement(Probe, { source, full: true })) })
    await chooseActivation(source)
    expect(actions.activationOverflowPending).toEqual({ rosterPlayerId: 'Reserve', source, slotType: 'PG', limits: { rosterSize: 1, irSlots: 2, taxiSlots: 1 } })
    await act(async () => { await actions.handleOverflowDrop('Active') })
    expect(mocks.activate).not.toHaveBeenCalled()
    expect(mocks.move).not.toHaveBeenCalled()
    expect(mocks.confirm).toHaveBeenCalledWith('Drop Active?', expect.stringContaining('Drop Active to activate Reserve?'), expect.any(Function), 'Drop and activate', true)
    const message = mocks.confirm.mock.calls[0][1]
    if (source === 'taxi') expect(message).toContain('cannot return to your team’s taxi')
    await act(async () => mocks.confirm.mock.calls[0][2]())
    expect(mocks.activate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ activateRosterPlayerId: 'Reserve', activateSource: source, freeRosterPlayerId: 'Active', freeAction: 'drop' }))
    expect(actions.activationOverflowPending).toBeNull()
})

it.each([false, true])('sends a confirmation for its own day after another is opened, until that day has passed, with overflow %s', async full => {
    const { showAlert } = await import('@/lib/alert')
    await act(async () => { screen = render(React.createElement(Probe, { full })) })
    await chooseActivation('taxi')
    if (full) await act(async () => { await actions.handleOverflowDrop('Active') })
    expect(mocks.confirm).toHaveBeenCalledOnce()
    await act(async () => screen.rerender(React.createElement(Probe, { full, date: '2026-10-25' })))
    await act(async () => mocks.confirm.mock.calls[0][2]())
    expect(mocks.activate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ gameDate: '2026-10-24' }))
    expect(showAlert).not.toHaveBeenCalled()
    mocks.today = '2026-10-25'
    await act(async () => mocks.confirm.mock.calls[0][2]())
    expect(mocks.activate).toHaveBeenCalledOnce()
    expect(showAlert).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^Could not /), expect.stringContaining('The day changed'))
})

const synthetic = 'synthetic roster: '
const changedLimits = { roster_size: 2, ir_slots: 2, taxi_slots: 1 }

it.each([false, true])(`${synthetic}sends a confirmed taxi activation once while limits load again, with overflow %s`, async full => {
    const { showAlert } = await import('@/lib/alert')
    await act(async () => { screen = render(React.createElement(Probe, { full })) })
    await chooseActivation('taxi')
    await act(async () => screen.rerender(React.createElement(Probe, { full, league: null })))
    if (full) await act(async () => { await actions.handleOverflowDrop('Active') })
    await act(async () => mocks.confirm.mock.calls[0][2]())
    expect(mocks.activate).toHaveBeenCalledOnce()
    expect(showAlert).not.toHaveBeenCalled()
})

it(`${synthetic}drops a confirmed taxi activation when limits change before the write`, async () => {
    const { showAlert } = await import('@/lib/alert')
    await act(async () => { screen = render(React.createElement(Probe)) })
    await chooseActivation('taxi')
    await act(async () => screen.rerender(React.createElement(Probe, { league: changedLimits })))
    await act(async () => mocks.confirm.mock.calls[0][2]())
    expect(mocks.activate).not.toHaveBeenCalled()
    expect(showAlert).toHaveBeenCalledWith('Roster settings changed', expect.any(String))
})

it.each(['ir', 'taxi'] as const)(
    `${synthetic}clears a full %s activation choice when limits change`, async source => {
        const { showAlert } = await import('@/lib/alert')
        await act(async () => { screen = render(React.createElement(Probe, { source, full: true })) })
        await chooseActivation(source)
        await act(async () => screen.rerender(React.createElement(Probe, { source, full: true, league: changedLimits })))
        await act(async () => { await actions.handleOverflowDrop('Active') })
        expect(mocks.confirm).not.toHaveBeenCalled()
        expect(actions.activationOverflowPending).toBeNull()
        expect(showAlert).toHaveBeenCalledWith('Roster settings changed', expect.any(String))
    })

it.each(['ir', 'taxi'] as const)(
    `${synthetic}writes nothing when %s limits change inside the drop confirmation`, async source => {
        const { showAlert } = await import('@/lib/alert')
        await act(async () => { screen = render(React.createElement(Probe, { source, full: true })) })
        await chooseActivation(source)
        await act(async () => { await actions.handleOverflowDrop('Active') })
        await act(async () => screen.rerender(React.createElement(Probe, { source, full: true, league: changedLimits })))
        await act(async () => mocks.confirm.mock.calls[0][2]())
        expect(mocks.activate).not.toHaveBeenCalled()
        expect(actions.activationOverflowPending).toBeNull()
        expect(showAlert).toHaveBeenCalledWith('Roster settings changed', expect.any(String))
    })

it(`${synthetic}still writes a confirmed full activation once when limits are unchanged`, async () => {
    await act(async () => { screen = render(React.createElement(Probe, { full: true })) })
    await chooseActivation('taxi')
    await act(async () => { await actions.handleOverflowDrop('Active') })
    await act(async () => screen.rerender(React.createElement(Probe, { full: true, league: { ...LIMITS } })))
    await act(async () => mocks.confirm.mock.calls[0][2]())
    expect(mocks.activate).toHaveBeenCalledOnce()
})

it.each([['over', 1, 0], ['within', 2, 1]] as const)('holds a move to IR while another change makes room, for a roster %s its limit', async (_where, size, sent) => {
    const { showAlert } = await import('@/lib/alert')
    void sendOne('roster:member', { target: 'Active', action: 'drop Active', place: size === 1 }, write => write(() => new Promise(() => {})))
    const bench = [player('Active'), player('Second')]
    await act(async () => { screen = render(React.createElement(Probe, { source: 'taxi', bench, league: { ...LIMITS, roster_size: size } })) })
    await act(async () => { await actions.handleTap({ kind: 'bench', index: 1 }) })
    await act(async () => { await actions.handleTap({ kind: 'ir', index: 0 }) })
    expect(mocks.toIR).toHaveBeenCalledTimes(sent)
    expect(showAlert).toHaveBeenCalledTimes(1 - sent)
    forgetSending()
})
