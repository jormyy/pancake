// @vitest-environment happy-dom
import './helpers/native-component-mocks'
import React from 'react'
import { act, render, fireEvent, type RenderResult } from '@testing-library/react'
import { elements, findByText, findAllByText } from '@/tests/helpers/dom-tree'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PlayerSearchItem } from '@/components/PlayerSearchItem'
import { PlayerHeader } from '@/components/player/PlayerHeader'
import { claimProcessWeekdayLabel } from '@/lib/waivers'
import { headerPlayer, playerRow, rosterStatus } from './helpers/fixtures'
vi.mock('@/hooks/use-league-timezone', () => ({ useLeagueTimezone: () => 'America/Los_Angeles' }))
vi.mock('@/components/ui/Sheet', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Sheet: mockHost('Sheet') }) })

vi.mock('@/lib/format', () => ({ countLabel: String, formatAvgPoints: String, formatPoints: String, formatStat: String, playerHeadshotUrl: () => null }))
vi.mock('@/lib/players', () => ({ getEligiblePositions: () => ['PG'] }))
vi.mock('@/lib/projections', () => ({ formatProjectionGame: () => null }))

const REASON = 'Weekly add limit reached (7/7 adds used this week). Adds reset Mon, Nov 2 at 12:00 AM ET.'
const CAPTION = 'Adds 7/7 · resets Mon, Nov 2 at 12:00 AM ET'
let renderer: RenderResult | null = null

afterEach(async () => {
    if (renderer) await act(async () => { renderer?.unmount() })
    renderer = null
})

async function renderSearchItem(props: Partial<React.ComponentProps<typeof PlayerSearchItem>> = {}) {
    await act(async () => {
        renderer = render(React.createElement(PlayerSearchItem, {
            item: playerRow(), currentMemberId: 'member', ownedMap: new Map(), waiverIds: new Set<string>(), isAdding: false,
            animate: false, onAdd: vi.fn(), onClick: vi.fn(), ...props,
        }))
    })
    return renderer!
}

describe('pickup entry points when the weekly add limit is reached', () => {
    it('search rows announce the block and still explain it on tap', async () => {
        const onAdd = vi.fn()
        const tree = await renderSearchItem({ addBlockedReason: REASON, onAdd })
        const add = tree.baseElement.querySelector<HTMLElement>('[aria-label="Claim Player A"]')!
        expect(add.getAttribute('aria-disabled')).toBe('true')
        expect(add.getAttribute('aria-description')).toBe(REASON)
        expect((add as HTMLButtonElement).disabled).toBe(false)
        await act(async () => { fireEvent.click(add) })
        expect(onAdd).toHaveBeenCalledWith(playerRow())
    })

    it('shows the scheduled waiver day and keeps the scheduled claim action visible', async () => {
        const clearsAt = new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString()
        const tree = await renderSearchItem({ waiverIds: new Set(['player-a']), waiverClearsAt: clearsAt })
        const claim = tree.baseElement.querySelector<HTMLElement>('[aria-label="Claim Player A"]')!
        expect((claim as HTMLButtonElement).disabled).toBe(false)
        expect(elements(tree.baseElement).filter((node) => node.tagName === 'SPAN').map((node) => node.textContent)).toContain(`W · ${claimProcessWeekdayLabel(clearsAt)}`)
        const button = elements(claim).find((node) => node.tagName === 'DIV' && String(node.className).split(' ').includes('addBtn'))!
        expect(String(button.className).split(' ')).toContain('addBtnWaiver')
    })

    it('opens the claim list for an already pending claim', async () => {
        const onAdd = vi.fn()
        const tree = await renderSearchItem({ waiverIds: new Set(['player-a']), claimPending: true, onAdd })
        const pending = tree.baseElement.querySelector<HTMLElement>('[aria-label="View claim for Player A"]')!
        expect(findByText(pending, 'View')).toBeDefined()
        await act(async () => { fireEvent.click(pending) })
        expect(onAdd).toHaveBeenCalledWith(playerRow())
    })

    it('search rows disable pickup while the screen is offline', async () => {
        const tree = await renderSearchItem({ addDisabled: true })
        const add = tree.baseElement.querySelector<HTMLElement>('[aria-label="Claim Player A"]')!
        expect((add as HTMLButtonElement).disabled).toBe(true)
        expect(add.getAttribute('aria-disabled')).toBe('true')
    })

    it('search rows are claim buttons when claims are available', async () => {
        const tree = await renderSearchItem()
        const add = tree.baseElement.querySelector<HTMLElement>('[aria-label="Claim Player A"]')!
        expect(add.getAttribute('aria-disabled')).toBe('false')
        expect(add.getAttribute('aria-description')).toBeNull()
    })

    async function renderHeader(status: ReturnType<typeof rosterStatus.freeAgent>, handlers: { onAdd: () => void; onClaim: () => void }) {
        await act(async () => {
            renderer = render(React.createElement(PlayerHeader, {
                player: headerPlayer(), rosterStatus: status, leagueActive: true,
                action: { label: 'Claim', disabled: false, busy: false,
                    onClick: status.status === 'on_waivers' ? handlers.onClaim : handlers.onAdd,
                    blockedReason: status.status === 'free_agent' ? REASON : null },
            }))
        })
        return renderer!
    }

    it('player header add action carries the supplied blocked reason', async () => {
        const onAdd = vi.fn()
        const tree = await renderHeader(rosterStatus.freeAgent(), { onAdd, onClaim: vi.fn() })
        const action = tree.baseElement.querySelector<HTMLElement>('[aria-label="Claim Player A"]')!
        expect(action.getAttribute('aria-disabled')).toBe('true')
        expect(action.getAttribute('aria-description')).toBe(REASON)
        await act(async () => { fireEvent.click(action) })
        expect(onAdd).toHaveBeenCalled()
    })

    it('player header claim action stays plain; the claim modal owns that gate', async () => {
        const onClaim = vi.fn()
        const tree = await renderHeader(rosterStatus.onWaivers(), { onAdd: vi.fn(), onClaim })
        const action = tree.baseElement.querySelector<HTMLElement>('[aria-label="Claim Player A"]')!
        expect(action.getAttribute('aria-disabled')).toBe('false')
        expect(action.getAttribute('aria-description')).toBeNull()
        expect(findAllByText(tree.baseElement, CAPTION)).toHaveLength(0)
        await act(async () => { fireEvent.click(action) })
        expect(onClaim).toHaveBeenCalled()
    })
    it('shows a pending claim in the player header and opens the claims list', async () => {
        const onClaim = vi.fn()
        await act(async () => {
            renderer = render(React.createElement(PlayerHeader, {
                player: headerPlayer(), rosterStatus: rosterStatus.onWaivers(), leagueActive: true,
                action: { label: 'View claim', 'aria-label': 'View claim for Player A', onClick: onClaim, disabled: false, busy: false },
            }))
        })
        const pending = renderer!.baseElement.querySelector<HTMLElement>('[aria-label="View claim for Player A"]')!
        expect(findByText(pending, 'View claim').textContent).toBe('View claim')
        await act(async () => { fireEvent.click(pending) })
        expect(onClaim).toHaveBeenCalledOnce()
    })

})

it('keeps the add button labeled and disables it during a pending write', async () => {
    const props = { item: playerRow(), currentMemberId: 'member', ownedMap: new Map(), waiverIds: new Set<string>(), isAdding: false, animate: false, onAdd: vi.fn(), onClick: vi.fn() }
    const tree = await renderSearchItem(props)
    const button = tree.baseElement.querySelector<HTMLElement>('[aria-label="Claim Player A"]')!
    expect(findByText(button, 'Add')).toBeDefined()
    await act(async () => tree.rerender(React.createElement(PlayerSearchItem, { ...props, isAdding: true })))
    expect((tree.baseElement.querySelector<HTMLElement>('[aria-label="Claim Player A"]')! as HTMLButtonElement).disabled).toBe(true)
    expect(findByText(tree.baseElement, 'Add')).toBeDefined()
})
