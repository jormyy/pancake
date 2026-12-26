// @vitest-environment happy-dom
import React from 'react'
import { findByLabel } from '@/tests/helpers/dom-tree'
import { act, render, fireEvent, type RenderResult } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { IRResolutionModal } from '@/components/IRResolutionModal'
import { rosterPlayer } from './helpers/fixtures'
vi.mock('@/components/Avatar', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Avatar: mockHost('Avatar') }) })
vi.mock('@/components/ui/Button', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Button: mockHost('Button') }) })
vi.mock('@/components/ui/Sheet', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Sheet: mockHost('Sheet') }) })
vi.mock('@/lib/format', () => ({ playerHeadshotUrl: () => null }))

it('returns to the remaining IR player after the first full-roster activation', async () => {
    const player = rosterPlayer().players
    const a = rosterPlayer({ id: 'ir-a', is_on_ir: true, players: { ...player, id: 'a', display_name: 'IR A' } })
    const b = rosterPlayer({ id: 'ir-b', is_on_ir: true, players: { ...player, id: 'b', display_name: 'IR B' } })
    const drop1 = rosterPlayer({ id: 'drop-1', players: { ...player, display_name: 'Drop One' } })
    const drop2 = rosterPlayer({ id: 'drop-2', players: { ...player, display_name: 'Drop Two' } })
    const onDropAndActivate = vi.fn().mockResolvedValue(undefined)
    const props = { visible: true, ineligibleIR: [a, b], activeRoster: [drop1, drop2], rosterSize: 2,
        pendingPlayerName: 'Pickup', onActivate: vi.fn(), onDropAndActivate, onCancel: vi.fn() }
    let r!: RenderResult
    await act(async () => { r = render(React.createElement(IRResolutionModal, props)) })
    const press = async (name: string) => {
        const button = findByLabel(r.baseElement, name)
        await act(async () => { await fireEvent.click(button) })
    }
    try {
        await press('Activate IR A')
        await press('Drop Drop One')
        expect(onDropAndActivate).toHaveBeenLastCalledWith(drop1, a)
        await act(async () => { r.rerender(React.createElement(IRResolutionModal, { ...props,
            ineligibleIR: [b], activeRoster: [{ ...a, is_on_ir: false }, drop2] })) })
        expect([...r.baseElement.querySelectorAll<HTMLElement>('[aria-label="Drop Drop Two"]')]).toHaveLength(0)
        await press('Activate IR B')
        await press('Drop Drop Two')
        expect(onDropAndActivate).toHaveBeenLastCalledWith(drop2, b)
    } finally { await act(async () => { r.unmount() }) }
})
