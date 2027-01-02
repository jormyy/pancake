// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createContext, useContext } from 'react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import { KeptTabs } from '@/components/navigation/KeptTabs'
import Trades from '@/components/screens/tabs/trades'
import type { ScreenScope } from '@/lib/cache/screen-cache'
import { storedDraftYear } from '@/lib/picks'
import { isPwaUpdateHeld } from '@/lib/pwa-update-guard'
import type { TradeBlockItem } from '@/lib/trades'

const post = vi.hoisted(() => vi.fn())
vi.mock('@/lib/supabase', () => ({ supabase: {} }))
vi.mock('@/lib/shared/api', () => ({ apiPost: post }))
vi.mock('@/hooks/use-roster-hold-ready', () => ({ useRosterHoldReady: () => true }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: useContext(Owner).account } }) }))
vi.mock('@/contexts/league-context', () => ({
    useLeagueContext() {
        const { member, league } = useContext(Owner)
        const current = { id: member, role: 'manager', team_name: 'Comets' }
        return { current, currentLeague: { id: league, status: 'active' }, memberships: [current], online: true }
    },
}))
vi.mock('@/hooks/use-screen-view', () => ({
    useScreenView(scope: ScreenScope | null) {
        const { season, member, items } = useContext(Owner)
        if (scope?.screen !== 'trade-block') return {}
        const block = items.map(item => ({ ...item, memberId: member }))
        return {
            loaded: true, refresh: async () => true,
            data: { context: { seasonId: season }, items: block, block, picks: [], roster: [], avgMap: {}, avgStatsMap: {} },
        }
    },
}))

const draft = 'Seeking two young guards and a later first-round pick; open to working out a three-team deal. Send alternatives including salary, player position, and pick protections. Please leave the third roster spot available while a waiver decision is pending.'
const listing = (round: number): TradeBlockItem => ({
    id: `listing-${round}`, memberId: 'member', teamName: 'Comets', updatedAt: '', note: 'Looking for guards',
    asset: { kind: 'pick', pickId: `pick-${round}`, seasonYear: storedDraftYear(2028), round, originalTeamName: 'Comets' },
})
const original = { account: 'user', member: 'member', league: 'league', season: 'season', items: [listing(1), listing(2)] }
const Owner = createContext(original)
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const edit = (round: number) => press(`Edit trade block note for 2028 Round ${round} pick`)
const field = (round: number) => screen.getByRole<HTMLTextAreaElement>('textbox', { name: `Trade block note for 2028 Round ${round} pick` })
const change = (round: number, value: string) => fireEvent.change(field(round), { target: { value } })

function openBlock(width: number) {
    const viewport = Object.assign(new EventTarget(), { width, height: 820, scale: 1 })
    vi.stubGlobal('visualViewport', viewport)
    const router = createMemoryRouter([{
        element: <KeptTabs />,
        children: [{ path: '/trades', element: <Trades /> }, { path: '/league', element: 'League' }],
    }], { initialEntries: ['/trades?tab=block'] })
    const show = (owner: typeof original) => <Owner value={owner}><RouterProvider router={router} useTransitions={false} /></Owner>
    const view = render(show(original))
    edit(1)
    change(1, draft)
    expect(isPwaUpdateHeld()).toBe(true)
    return {
        go: (to: string) => act(async () => { await router.navigate(to) }),
        resize: (next: number) => act(() => { viewport.width = next; viewport.dispatchEvent(new Event('resize')) }),
        update: (owner: typeof original) => view.rerender(show(owner)),
    }
}

afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    post.mockReset()
})

it('keeps the exact draft and uninterrupted hold through a hidden resize and a remount during save', async () => {
    const { go, resize } = openBlock(1440)
    const released = vi.fn()
    const observe = () => { if (!isPwaUpdateHeld()) released() }
    window.addEventListener('pancake-pwa-hold-change', observe)
    try {
        expect(draft).toHaveLength(249)
        await go('/league')
        resize(960)
        expect(isPwaUpdateHeld()).toBe(true)
        await go('/trades')
        expect(screen.queryByDisplayValue(draft)).not.toBeNull()
        expect(post).not.toHaveBeenCalled()
        const save = Promise.withResolvers<{ tradeBlockItemId: string }>()
        post.mockReturnValue(save.promise)
        await act(async () => { press('Save note') })
        resize(1440)
        expect(field(1).value).toBe(draft)
        expect(field(1).readOnly).toBe(true)
        expect(released).not.toHaveBeenCalled()
        await act(async () => { save.resolve({ tradeBlockItemId: 'listing-1' }) })
        expect(screen.queryByRole('textbox')).toBeNull()
        expect(isPwaUpdateHeld()).toBe(false)
        expect(post).toHaveBeenCalledTimes(1)
        expect(post).toHaveBeenCalledWith('/trades/block', expect.objectContaining({ pickId: 'pick-1', note: draft }))
    } finally {
        window.removeEventListener('pancake-pwa-hold-change', observe)
    }
})

it('keeps concurrent notes separate from phone to desktop, through failed save, removal and cancel', async () => {
    const { go, resize, update } = openBlock(375)
    edit(2)
    change(2, '  Another offer\nwith protections  ')
    await go('/league')
    resize(1440)
    await go('/trades')
    expect(screen.queryByDisplayValue(draft)).not.toBeNull()
    expect(field(2).value).toBe('  Another offer\nwith protections  ')
    expect(post).not.toHaveBeenCalled()
    update({ ...original, items: [listing(2)] })
    expect(screen.queryByDisplayValue(draft)).toBeNull()
    post.mockRejectedValueOnce(new Error('Not saved'))
    await act(async () => { press('Save note') })
    resize(375)
    expect(field(2).value).toBe('  Another offer\nwith protections  ')
    expect(isPwaUpdateHeld()).toBe(true)
    press('Cancel')
    expect(isPwaUpdateHeld()).toBe(false)
    edit(2)
    expect(field(2).value).toBe('Looking for guards')
    expect(post).toHaveBeenCalledTimes(1)
})

it('does not carry an edit to a new season, manager, league, account or replacement listing', () => {
    const { update } = openBlock(1440)
    let owner = original
    for (const changeScope of [{ season: 'next' }, { member: 'next' }, { league: 'next' }, { account: 'next' }, { items: [listing(2)] }]) {
        owner = { ...owner, ...changeScope }
        update(owner)
        expect(screen.queryByRole('textbox')).toBeNull()
        expect(isPwaUpdateHeld()).toBe(false)
        if (owner.items.length > 1) {
            edit(1)
            expect(field(1).value).toBe('Looking for guards')
            change(1, draft)
        }
    }
    expect(post).not.toHaveBeenCalled()
})
