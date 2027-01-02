// @vitest-environment happy-dom
// A press on a player starts that player's read, so the page opens sooner. It must cost no read of its own:
// the page joins it, and a touch sends it only once the finger lifts, which a scroll never does.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PlayerSearchItem } from '@/components/PlayerSearchItem'
import { PlayerPreparation } from '@/components/navigation/PlayerPreparation'
import { TradePlayerLink } from '@/components/trades/TradePlayerLink'
import { usePlayerScreenData } from '@/hooks/use-player-screen-data'
import { clearScreenViews } from '@/lib/cache/screen-cache'
import { notifyMemberClaimsChanged } from '@/lib/claim-updates'
import { playerRow } from '@/tests/helpers/fixtures'
import { playerPayload } from '@/tests/helpers/player-view-fixture'

const state = vi.hoisted(() => ({ owner: 'account', validated: true, reads: [] as string[], reply: async (): Promise<object> => ({}) }))
vi.mock('@/lib/navigation', () => ({ useIsFocused: () => true, useRouter: () => ({ push: vi.fn() }) }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({ current: { id: 'member' }, currentLeague: { id: 'league' }, membershipValidated: state.validated }) }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'account' } }) }))
vi.mock('@/hooks/use-league-timezone', () => ({ useLeagueTimezone: () => 'America/Los_Angeles' }))
vi.mock('@/lib/deferred-screens', () => ({ deferredPlayerDetail: { preload: async () => undefined } }))
vi.mock('@/lib/session-cache-registry', () => ({ sessionOwner: () => state.owner, sessionGeneration: () => 0, onSessionCachesCleared: () => {} }))
vi.mock('@/lib/supabase', () => ({ supabase: { auth: { getSession: async () => ({ data: { session: { user: { id: state.owner }, access_token: 'fixture' } } }) } }, readStoredAuthState: () => ({ session: null, status: 'missing' }) }))

function PlayerPage() {
    const page = usePlayerScreenData('p1', 'league', { ownerKey: JSON.stringify(['account', 'member']) })
    return <h1>{page.player?.display_name}</h1>
}
const app = (page: boolean) => <><PlayerPreparation /><TradePlayerLink playerId="p1" name="Player One" />{page && <PlayerPage />}</>
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(20) })
const press = (type: 'pointerDown' | 'pointerUp', init: PointerEventInit, label = 'View Player One stats') => fireEvent[type](screen.getByLabelText(label), { isPrimary: true, button: 0, ...init })
const overviews = () => state.reads.filter(read => read.includes('overview'))

beforeEach(() => {
    vi.useFakeTimers()
    clearScreenViews()
    state.owner = 'account'
    state.validated = true
    state.reads = []
    state.reply = async () => playerPayload('p1')
    vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
        if (input.includes('/version')) return new Response(JSON.stringify({ version: '1', changes: [] }))
        state.reads.push(decodeURIComponent(input) + String(init?.body ?? ''))
        return new Response(JSON.stringify(await state.reply()))
    }))
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals() })

it.each([['mouse', 'pointerDown'], ['touch', 'pointerUp']] as const)('starts the player page\'s read on a %s %s and sends no second one', async (pointerType, type) => {
    const view = render(app(false))
    if (pointerType === 'touch') {
        press('pointerDown', { pointerType })
        await settle()
        expect(state.reads).toEqual([])
    }
    press(type, { pointerType })
    await settle()
    expect(overviews()).toHaveLength(1)
    expect(overviews()[0]).toContain('p1')

    view.rerender(app(true))
    await settle()
    expect(screen.getByRole('heading').textContent).toBe('p1')
    expect(overviews()).toHaveLength(1)
})

it.each([['', false], [' and the membership was checked again', true]])('never shows a reply from before a claim that was confirmed while it was on its way%s', async (_moment, recheck) => {
    const before = Promise.withResolvers<object>()
    state.reply = () => before.promise
    const view = render(app(false))
    press('pointerDown', { pointerType: 'mouse' })
    await settle()
    if (recheck) {
        for (const validated of [false, true]) {
            state.validated = validated
            view.rerender(app(false))
        }
    }
    notifyMemberClaimsChanged('member')
    view.rerender(app(true))
    state.reply = async () => ({ ...playerPayload('p1'), player: { id: 'p1', display_name: 'After the claim' } })
    before.resolve(playerPayload('p1'))
    await settle()
    expect(screen.getByRole('heading').textContent).toBe('After the claim')
    expect(overviews()).toHaveLength(2)
})

it.each([
    ['a second mouse button', 'pointerDown', { pointerType: 'mouse', button: 2 }],
    ['Ctrl held with the mouse', 'pointerDown', { pointerType: 'mouse', ctrlKey: true }],
    ['a second finger', 'pointerUp', { pointerType: 'touch', isPrimary: false }],
    ['a pen\'s side button', 'pointerUp', { pointerType: 'pen', button: 2 }],
    ['a finger lifted outside the button', 'pointerUp', { pointerType: 'touch', clientX: 150, clientY: 60 }],
] as const)('reads nothing for %s, which opens no page', async (_press, type, init) => {
    render(app(false))
    screen.getByRole('button').getBoundingClientRect = () => new DOMRect(0, 0, 200, 40)
    press(type, init)
    await settle()
    expect(state.reads).toEqual([])
})

it.each([
    ['the membership is still being checked', () => { state.validated = false }],
    ['another account has just signed in', () => { state.owner = 'other' }],
])('reads nothing while %s', async (_moment, arrange) => {
    arrange()
    render(app(false))
    press('pointerDown', { pointerType: 'mouse' })
    await settle()
    expect(state.reads).toEqual([])
})

it('starts the read for a press on a Players row, and not for one on its Claim button or on a row that cannot open yet', async () => {
    const player = playerRow()
    render(<><PlayerPreparation /><PlayerSearchItem item={player} currentMemberId="member" ownedMap={new Map()} waiverIds={new Set()}
        isAdding={false} animate={false} onAdd={vi.fn()} onClick={vi.fn()} /></>)
    press('pointerDown', { pointerType: 'mouse' }, `Claim ${player.display_name}`)
    await settle()
    screen.getByLabelText<HTMLButtonElement>(`Open ${player.display_name}`).disabled = true
    press('pointerDown', { pointerType: 'mouse' }, `Open ${player.display_name}`)
    await settle()
    expect(state.reads).toEqual([])

    screen.getByLabelText<HTMLButtonElement>(`Open ${player.display_name}`).disabled = false
    press('pointerDown', { pointerType: 'mouse' }, `Open ${player.display_name}`)
    await settle()
    expect(overviews()).toHaveLength(1)
    expect(overviews()[0]).toContain(player.id)
})
