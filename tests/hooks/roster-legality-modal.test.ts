// @vitest-environment happy-dom
import React from 'react'
import { act, render, fireEvent, type RenderResult } from '@testing-library/react'
import { pressables } from '@/tests/helpers/dom-tree'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useRosterLegality } from '@/hooks/use-roster-legality'
import { FeedbackProvider } from '@/components/ui/feedback'
import { IRResolutionModal } from '@/components/IRResolutionModal'
import type { RosterLimits } from '@/lib/roster-capacity'
import { rosterPlayer } from '../helpers/fixtures'

const state = vi.hoisted(() => ({ roster: vi.fn(), drop: vi.fn(), move: vi.fn(), activate: vi.fn(), swap: vi.fn(), changed: vi.fn(), alert: vi.fn() }))
vi.mock('@/lib/roster', () => ({ getRoster: state.roster, dropPlayer: state.drop, toggleIR: state.move }))
vi.mock('@/lib/roster-add-flow', () => ({ resolveRosterAddIRConflict: state.activate, swapHealthyIrWithInjured: state.swap }))
vi.mock('@/lib/alert', () => ({ showAlert: state.alert }))
vi.mock('@/components/player/PlayerRowContent', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ PlayerRowContent: mockHost('PlayerRowContent') }) })
vi.mock('@/components/ui/Sheet', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Sheet: ({ children, visible, ...props }: React.PropsWithChildren<{ visible: boolean }>) => visible ? React.createElement(mockHost('Sheet'), props, children) : null }) })

let screen: RenderResult
let latest: ReturnType<typeof useRosterLegality>

const healthy = rosterPlayer({ id: 'healthy', is_on_ir: true })
healthy.players = { ...healthy.players, display_name: 'Healthy', injury_status: null }
const eligible = rosterPlayer({ id: 'eligible', is_on_ir: true })
eligible.players = { ...eligible.players, display_name: 'Eligible', injury_status: 'Out' }

const Probe = ({ limits }: { limits: RosterLimits | null }) => {
    latest = useRosterLegality({ memberId: 'member', leagueId: 'league', limits, onChanged: state.changed })
    return React.createElement(FeedbackProvider, null, React.createElement(IRResolutionModal, latest.modalProps))
}

const labels = () => pressables(screen.baseElement).map(node => node.getAttribute('aria-label') ?? '')

beforeEach(async () => {
    vi.resetAllMocks()
    state.roster.mockResolvedValue([healthy])
    await act(async () => { screen = render(React.createElement(Probe, { limits: { rosterSize: 20, irSlots: 2, taxiSlots: 2 } })) })
})
afterEach(async () => { await act(async () => screen?.unmount()) })

it('keeps the capacity-independent Drop and hides capacity actions when limits disappear', async () => {
    await act(async () => { await latest.check() })
    expect(labels()).toEqual(expect.arrayContaining(['Activate Healthy', 'Drop Healthy']))
    await act(async () => screen.rerender(React.createElement(Probe, { limits: null })))
    expect(labels()).toContain('Drop Healthy')
    expect(labels()).not.toContain('Activate Healthy')
    expect(labels().some(label => label.startsWith('Swap '))).toBe(false)
    expect(labels().some(label => label.startsWith('Move '))).toBe(false)
})

it('drops once and closes the sheet when limits are unknown', async () => {
    await act(async () => { await latest.check() })
    await act(async () => screen.rerender(React.createElement(Probe, { limits: null })))
    state.drop.mockImplementationOnce(async () => { state.roster.mockResolvedValue([]) })
    const click = (label: string) => act(async () => { fireEvent.click(screen.getByLabelText(label)) })
    await click('Drop Healthy')
    expect(state.drop).not.toHaveBeenCalled()
    expect(screen.baseElement.textContent).toContain('Drop Healthy?')
    expect(screen.baseElement.textContent).toMatch(/waivers.*another team.*undo/is)
    await click('Cancel')
    expect(state.drop).not.toHaveBeenCalled()
    expect(latest.modalProps.visible).toBe(true)
    await click('Drop Healthy')
    await click('Drop')
    expect(state.roster.mock.invocationCallOrder[1]).toBeLessThan(state.drop.mock.invocationCallOrder[0])
    expect(state.drop).toHaveBeenCalledExactlyOnceWith('healthy')
    expect(latest.modalProps.visible).toBe(false)
    expect(state.changed).toHaveBeenCalledOnce()
})

it('does not list an eligible reserve row when limits are unknown', async () => {
    state.roster.mockResolvedValue([healthy, eligible])
    await act(async () => { await latest.check() })
    await act(async () => screen.rerender(React.createElement(Probe, { limits: null })))
    expect(labels()).toContain('Drop Healthy')
    expect(labels()).not.toContain('Drop Eligible')
})

it('alerts and closes when Activate is pressed after limits load from an unknown-limit sheet', async () => {
    await act(async () => screen.rerender(React.createElement(Probe, { limits: null })))
    await act(async () => { await latest.check() })
    expect(labels()).toContain('Drop Healthy')
    await act(async () => screen.rerender(React.createElement(Probe, { limits: { rosterSize: 20, irSlots: 2, taxiSlots: 2 } })))
    expect(labels()).toContain('Activate Healthy')
    await act(async () => fireEvent.click([...screen.baseElement.querySelectorAll<HTMLElement>('[aria-label="Activate Healthy"]')][0]))
    expect(state.activate).not.toHaveBeenCalled()
    expect(state.alert).toHaveBeenCalledWith('Roster settings changed', expect.any(String))
    expect(latest.modalProps.visible).toBe(false)
})
