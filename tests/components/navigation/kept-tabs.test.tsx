// @vitest-environment happy-dom
// Changing between the five main tabs shows a finished page within 10 ms, so an opened tab's page is kept.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createMemoryRouter, RouterProvider, useLocation } from 'react-router'
import { useEffect, useState } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { KeptTabs } from '@/components/navigation/KeptTabs'
import { prepareTab } from '@/contexts/kept-tab'
import { ModalLayer } from '@/components/ui/ModalLayer'
import { TradeReviewCancellation } from '@/components/trades/TradeReviewCancellation'
import { useDraftRoomLauncher } from '@/hooks/use-draft-room-launcher'
import { clearSessionCaches, setSessionOwner } from '@/lib/session-cache-registry'
import type { Trade } from '@/lib/trades'

const state = vi.hoisted(() => ({ user: { id: 'user-1' }, member: { id: 'member-1' }, withdraw: vi.fn(), findDraft: vi.fn() }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: state.user }) }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({ current: state.member }) }))
vi.mock('@/lib/alert', () => ({ showAlert: vi.fn(), confirmAction: (_title: string, _message: string, confirm: () => void) => confirm() }))
vi.mock('@/lib/trades', () => ({ withdrawTrade: state.withdraw }))
vi.mock('@/lib/draft', () => ({ acquireJoinableDraft: state.findDraft }))

const running = new Set<string>()
const addresses: Record<string, string> = {}

function Page({ name }: { name: string }) {
    const { pathname, search } = useLocation()
    addresses[name] = pathname + search
    const [count, setCount] = useState(0)
    const [asking, setAsking] = useState(false)
    useEffect(() => { running.add(name); return () => { running.delete(name) } }, [name])
    return <>
        <h1>{name}</h1>
        <button onClick={() => setCount(value => value + 1)}>Count {count}</button>
        <button onClick={() => setAsking(true)}>Ask</button>
        <ModalLayer visible={asking}><p>Sure?</p></ModalLayer>
    </>
}

function DraftPage() {
    const { openDraftRoom } = useDraftRoomLauncher('league-1', { scopeKey: 'member-1' })
    return <button onClick={() => { void openDraftRoom() }}>Open draft</button>
}

const acceptedTrade = { id: 'trade-1', status: 'accepted', proposerMemberId: 'member-1', vetoWindowExpiresAt: '2999-01-01T00:00:00Z' } as Trade

let router: ReturnType<typeof createMemoryRouter>
const go = (to: string) => act(async () => { await router.navigate(to) })
const tab = (path: string) => document.querySelector<HTMLElement>(`[data-tab="${path}"]`)
const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })) })

beforeEach(() => {
    state.user = { id: 'user-1' }
    state.member = { id: 'member-1' }
    running.clear()
    clearSessionCaches()
    setSessionOwner('user-1')
    router = createMemoryRouter([
        {
            element: <KeptTabs />,
            children: [
                { path: '/roster', element: <Page name="Roster" /> },
                { path: '/players', element: <Page name="Players" /> },
                { path: '/trades', element: <TradeReviewCancellation trade={acceptedTrade} memberId="member-1" /> },
                { path: '/league', element: <DraftPage /> },
                { path: '/profile', element: <Page name="Profile" /> },
            ],
        },
        { path: '/rookie-draft-room', element: <h1>Draft room</h1> },
    ], { initialEntries: ['/roster'] })
    render(<RouterProvider router={router} useTransitions={false} />)
})
afterEach(() => { vi.useRealTimers(); cleanup(); router.dispose() })

it('returns to the same page, as the person left it', async () => {
    await press('Count 0')
    const page = screen.getByRole('heading', { name: 'Roster' })
    await go('/players')
    expect(screen.getAllByRole('heading').map(node => node.textContent)).toEqual(['Players'])
    await go('/roster')
    expect(screen.getByRole('heading')).toBe(page)
    expect(screen.getByRole('button', { name: 'Count 1' })).toBeTruthy()
})

it('stops a background tab\'s effects and starts them again on return', async () => {
    await go('/players')
    expect([...running]).toEqual(['Players'])
    await go('/roster')
    expect([...running]).toEqual(['Roster'])
})

it('leaves a background tab at its own address', async () => {
    await go('/roster?claims=1')
    await go('/players?section=waivers')
    expect(addresses).toMatchObject({ Roster: '/roster?claims=1', Players: '/players?section=waivers' })
    await go('/roster')
    expect(addresses.Roster).toBe('/roster')
})

it('keeps a background page laid out, and shows it again when its link is pressed', async () => {
    await go('/players')
    await waitFor(() => expect(tab('/roster')!.style.visibility).toBe('hidden'))
    expect((tab('/roster')!.firstElementChild as HTMLElement).style.display).toBe('')
    prepareTab('/roster')
    expect(tab('/roster')!.style.visibility).toBe('')
})

// A tab link can be pressed before the tab it leaves has had its first frame.
it('shows the opened tab for good when its link was pressed before the first frame', async () => {
    await go('/players')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] })
    await go('/roster')
    prepareTab('/players')
    vi.advanceTimersByTime(20)
    await go('/players')
    vi.advanceTimersByTime(5000)
    expect(tab('/players')!.style.visibility).toBe('')
    expect(tab('/roster')!.style.visibility).toBe('hidden')
})

it('keeps a pressed tab ready for a second, then hides it again if the press is cancelled', async () => {
    await go('/players')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] })
    await go('/roster')
    prepareTab('/players')
    vi.advanceTimersByTime(900)
    expect(tab('/players')!.style.visibility).toBe('')
    vi.advanceTimersByTime(200)
    expect(tab('/players')!.style.visibility).toBe('hidden')
    expect(tab('/roster')!.style.visibility).toBe('')
})

it.each([
    ['another account', () => { state.user = { id: 'user-2' } }],
    ['another league', () => { state.member = { id: 'member-2' } }],
])('starts every tab over for %s', async (_owner, change) => {
    await press('Count 0')
    await go('/players')
    change()
    await go('/profile')
    expect(tab('/roster')).toBeNull()
    await go('/roster')
    expect(screen.getByRole('button', { name: 'Count 0' })).toBeTruthy()
})

it('starts a tab over when it was left with a dialog open', async () => {
    await press('Ask')
    await go('/players')
    await go('/roster')
    expect(screen.queryByRole('dialog')).toBeNull()
})

it('does not leave a button busy when its action finishes in the background', async () => {
    let finish = () => {}
    state.withdraw.mockReturnValue(new Promise<void>(resolve => { finish = resolve }))
    await go('/trades')
    await press('Cancel trade')
    await go('/roster')
    await act(async () => { finish() })
    await go('/trades')
    expect((screen.getByRole('button', { name: 'Cancel trade' }) as HTMLButtonElement).disabled).toBe(false)
})

it('does not open the draft room after the person has moved on', async () => {
    let find = (_draft: object) => {}
    state.findDraft.mockImplementation(() => ({ promise: new Promise(resolve => { find = resolve }), release: () => {} }))
    await go('/league')
    await press('Open draft')
    await go('/roster')
    await go('/league')
    await act(async () => { find({ id: 'draft-1', draftType: 'snake' }) })
    expect(router.state.location.pathname).toBe('/league')
})
