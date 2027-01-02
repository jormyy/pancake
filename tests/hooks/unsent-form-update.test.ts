// @vitest-environment happy-dom
import { createElement } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { KeptTabs } from '@/components/navigation/KeptTabs'
import { TradeBlockListingRow } from '@/components/trades/TradeListRow'
import { storedDraftYear } from '@/lib/picks'
import { holdPwaUpdate, isPwaUpdateHeld } from '@/lib/pwa-update-guard'
import type { TradeBlockItem } from '@/lib/trades'

const owner = vi.hoisted(() => ({ member: 'member' }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'user' } }) }))
vi.mock('@/contexts/league-context', () => ({
    useLeagueContext: () => ({ current: { id: owner.member } }),
}))
vi.mock('@/lib/supabase', () => ({ supabase: {} }))

const item: TradeBlockItem = {
    id: 'listing',
    memberId: 'member',
    teamName: 'Team',
    updatedAt: '',
    note: 'Open to offers',
    asset: {
        kind: 'pick',
        pickId: 'pick',
        seasonYear: storedDraftYear(2028),
        round: 1,
        originalTeamName: 'Team',
    },
}
const save = vi.fn<() => Promise<boolean>>()
let router: ReturnType<typeof createMemoryRouter>
const go = (to: string) =>
    act(async () => {
        await router.navigate(to)
    })
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))
const change = (value: string) =>
    fireEvent.change(screen.getByRole('textbox'), { target: { value } })

beforeEach(() => {
    owner.member = item.memberId
    save.mockReset()
    const listing = createElement(TradeBlockListingRow, {
        item: { _type: 'blockItem', item },
        myMemberId: item.memberId,
        blockBusyId: null,
        onRemove: vi.fn(),
        onSaveNote: save,
    })
    router = createMemoryRouter(
        [
            {
                element: createElement(KeptTabs),
                children: [
                    { path: '/trades', element: listing },
                    { path: '/players', element: 'Players' },
                    { path: '/roster', element: 'Roster' },
                ],
            },
        ],
        { initialEntries: ['/trades'] },
    )
    render(createElement(RouterProvider, { router, useTransitions: false }))
    press(/^Edit trade block note/)
    expect(isPwaUpdateHeld()).toBe(false)
    change('Young guards')
    expect(isPwaUpdateHeld()).toBe(true)
})
afterEach(() => {
    cleanup()
    router.dispose()
})

it('protects a kept note until reverted or cancelled, independently of a pending write', async () => {
    await go('/players')
    expect(isPwaUpdateHeld()).toBe(true)
    await go('/trades')
    expect(screen.getByDisplayValue('Young guards')).toBeTruthy()
    expect(isPwaUpdateHeld()).toBe(true)
    const release = holdPwaUpdate('pending write')
    try {
        change('Open to offers')
        expect(isPwaUpdateHeld()).toBe(true)
    } finally {
        release()
    }
    expect(isPwaUpdateHeld()).toBe(false)
    change('Another offer')
    expect(isPwaUpdateHeld()).toBe(true)
    press('Cancel')
    expect(isPwaUpdateHeld()).toBe(false)
    expect(save).not.toHaveBeenCalled()
})

it('releases the hidden note when changing leagues drops its tab', async () => {
    await go('/players')
    expect(isPwaUpdateHeld()).toBe(true)
    owner.member = 'next-member'
    await go('/roster')
    expect(isPwaUpdateHeld()).toBe(false)
})

it('releases the hidden note when its save succeeds in the background', async () => {
    const result = Promise.withResolvers<boolean>()
    save.mockReturnValue(result.promise)
    press('Save note')
    await go('/players')
    expect(isPwaUpdateHeld()).toBe(true)
    await act(async () => {
        result.resolve(true)
    })
    expect(isPwaUpdateHeld()).toBe(false)
    await go('/trades')
    expect(screen.queryByRole('textbox')).toBeNull()
})
