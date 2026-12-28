// @vitest-environment happy-dom
import '../helpers/native-component-mocks'
import React from 'react'
import { act, render, fireEvent, type RenderResult } from '@testing-library/react'
import { findAllMocks } from '@/tests/helpers/mock-host'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { IRSwapModal } from '@/components/IRSwapModal'
import { rosterPlayer } from '../helpers/fixtures'

vi.mock('@/components/player/PlayerRowContent', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ PlayerRowContent: mockHost('PlayerRowContent') }) })
vi.mock('@/components/ui/Sheet', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({
    Sheet: ({ children, visible, ...props }: React.PropsWithChildren<{ visible: boolean }>) =>
        visible ? React.createElement(mockHost('Sheet'), props, children) : null,
}) })

let screen: RenderResult
afterEach(async () => { await act(async () => screen?.unmount()) })

function makePlayer(id: string, name: string, injuryStatus: string | null, isOnIr = false, locked = false) {
    const row = rosterPlayer({ id, is_on_ir: isOnIr })
    row.players = { ...row.players, id: `p-${id}`, display_name: name, injury_status: injuryStatus }
    if (locked) {
        row.assetLocks = [{
            assetKind: 'player',
            assetId: id,
            sourceKind: 'trade',
            sourceId: 'trade-1',
            reason: 'Locked by trade.',
        }]
    }
    return row
}

describe('IRSwapModal', () => {
    it('sorts healthy/non-IR-eligible IR occupants first, then alphabetical, and triggers onSwap', async () => {
        const injured = makePlayer('injured', 'Jimmy Butler', 'Out')
        const irOutA = makePlayer('ir-out-a', 'Aaron Gordon', 'Out', true)
        const irHealthyZ = makePlayer('ir-healthy-z', 'Zach LaVine', null, true)
        const irHealthyA = makePlayer('ir-healthy-a', 'Alex Caruso', 'DTD', true)
        const onSwap = vi.fn()

        await act(async () => {
            screen = render(React.createElement(IRSwapModal, {
                injuredPlayer: injured,
                irPlayers: [irOutA, irHealthyZ, irHealthyA],
                irSlots: 3,
                saving: false,
                onSwap,
                onCancel: vi.fn(),
            }))
        })

        const rows = findAllMocks(screen.baseElement, 'PlayerRowContent')
        expect(rows.map((r) => r.props.name)).toEqual(['Alex Caruso', 'Zach LaVine', 'Aaron Gordon'])

        const swapBtn = screen.baseElement.querySelector<HTMLElement>('[aria-label="Swap Alex Caruso with Jimmy Butler"]')!
        expect(swapBtn.textContent).toBe('Swap')
        expect((swapBtn as HTMLButtonElement).disabled).toBe(false)
        await act(async () => fireEvent.click(swapBtn))
        expect(onSwap).toHaveBeenCalledExactlyOnceWith('ir-healthy-a')
    })

    it('disables locked IR rows and passes locks and accessibilityHint', async () => {
        const injured = makePlayer('injured', 'Jimmy Butler', 'Out')
        const lockedIr = makePlayer('ir-locked', 'Paolo Banchero', 'Out', true, true)
        const openIr = makePlayer('ir-open', 'Alex Caruso', null, true, false)

        await act(async () => {
            screen = render(React.createElement(IRSwapModal, {
                injuredPlayer: injured,
                irPlayers: [lockedIr, openIr],
                irSlots: 2,
                saving: false,
                onSwap: vi.fn(),
                onCancel: vi.fn(),
            }))
        })

        const rows = findAllMocks(screen.baseElement, 'PlayerRowContent')
        const lockedRow = rows.find((r) => r.props.name === 'Paolo Banchero')!
        expect(lockedRow.props.locks).toHaveLength(1)

        const lockedBtn = screen.baseElement.querySelector<HTMLElement>('[aria-label="Swap Paolo Banchero with Jimmy Butler"]')!
        expect((lockedBtn as HTMLButtonElement).disabled).toBe(true)
        expect(lockedBtn.getAttribute('aria-description')).toContain('pending trade')

        const openBtn = screen.baseElement.querySelector<HTMLElement>('[aria-label="Swap Alex Caruso with Jimmy Butler"]')!
        expect((openBtn as HTMLButtonElement).disabled).toBe(false)
    })

    it('returns null when injuredPlayer is null', async () => {
        await act(async () => {
            screen = render(React.createElement(IRSwapModal, {
                injuredPlayer: null,
                irPlayers: [],
                irSlots: 2,
                saving: false,
                onSwap: vi.fn(),
                onCancel: vi.fn(),
            }))
        })
        expect(screen.container.innerHTML).toBe('')
    })
})
