// @vitest-environment happy-dom
import { boundary, held } from '../helpers/screen-view-boundary'
import { createElement as el, Fragment } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { KeptTabs } from '@/components/navigation/KeptTabs'
import { LeagueAccessNotice } from '@/components/LeagueAccessNotice'
import { useScreenView } from '@/hooks/use-screen-view'
import { cachedScreenView, saveScreenView } from '@/lib/cache/screen-cache'
import { screenScope } from '@/lib/cache/screen-scope'

vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: boundary.owner } }) }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({ current: { id: 'member' }, memberships: [{ id: 'member' }], online: boundary.online }) }))

const today = '2026-10-28'
const yesterday = '2026-10-27'
const context = { leagueId: 'league', memberId: 'member', seasonId: 'season', today: yesterday }
let router: ReturnType<typeof createMemoryRouter>
function open(path: string, page: () => React.ReactElement) {
    router = createMemoryRouter([{ element: el(KeptTabs), children: [{ path, element: el(page) }, { path: '/players', element: el('h1', null, 'Players') }] }], { initialEntries: [path] })
    return render(el(Fragment, null, el(LeagueAccessNotice), el(RouterProvider, { router, useTransitions: false })))
}

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-10-28T14:00:00Z'))
    boundary.online = false
})
afterEach(() => { cleanup(); router.dispose() })

// A cold new day has no current key. Only the visible display may show the prior day while today's request runs.
it('dates the latest matching roster, keeps lock reads empty and replaces it in place on today’s reply', async () => {
    const roster = screenScope('roster', 'league', 'member')
    const previous = { ...roster, params: { date: yesterday } }
    saveScreenView(previous, { context, roster: ['White'] }, '3')
    saveScreenView({ ...roster, params: { date: '2026-10-26' } }, { context: { ...context, today: '2026-10-26' }, roster: ['Earlier'] }, '2')
    const result = held<unknown>()
    boundary.read.mockReturnValue(result.promise)
    boundary.online = true
    const page = open('/roster', () => {
        const display = useScreenView<{ roster: string[] }>(roster, true, { savedDay: true })
        const locks = useScreenView(screenScope('roster', 'league', 'member'), false)
        return el('section', null, display.data?.roster[0], locks.data ? 'Locks loaded' : null)
    })
    const list = page.container.querySelector('section')!
    expect(list.textContent).toBe('White')
    expect(page.getByRole('status').textContent).toContain('Oct 27, 2026')
    expect(cachedScreenView(roster)).toBeUndefined()
    list.scrollTop = 320
    await act(async () => result.resolve({ context: { ...context, today }, roster: ['Holiday'] }))
    expect(page.queryByRole('status')).toBeNull()
    expect(page.container.querySelector('section')).toBe(list)
    expect(list.scrollTop).toBe(320)
    expect(list.textContent).toBe('Holiday')
    expect(boundary.read.mock.calls.map(([scope]) => scope.params.date)).toEqual([today])
})

it('never falls back to an editable waiver list or claim form, even inside a saved roster tab', () => {
    const claims = screenScope('roster', 'league', 'member', { section: 'waivers' })
    const form = screenScope('claim-editor', 'league', 'member', { playerId: 'white' })
    for (const scope of [claims, form]) {
        saveScreenView({ ...scope, params: { ...scope.params, date: yesterday } }, { context, claims: [{ bidAmount: 17 }] }, '3')
    }
    const page = open('/roster', () => {
        const list = useScreenView(claims, true, { savedDay: true })
        const editor = useScreenView(form, true, { savedDay: true })
        return el('section', null, list.data || editor.data ? 'Old bid' : 'No current bid')
    })
    expect(page.container.querySelector('section')?.textContent).toBe('No current bid')
})

it('does not borrow another account, league, membership, season or section on a day miss', () => {
    const scope = screenScope('roster', 'league', 'member', { date: yesterday })
    for (const change of [{ accountId: 'other' }, { leagueId: 'second' }, { memberId: 'former' }, { params: { date: yesterday, section: 'waivers' } }]) {
        saveScreenView({ ...scope, ...change }, { context: { ...context, ...change }, roster: ['Private'] }, '4')
    }
    saveScreenView(scope, { context: { ...context, seasonId: 'earlier' }, roster: ['Last season'] }, '5')
    const current = screenScope('roster', 'league', 'member')
    const page = open('/roster', () => {
        const display = useScreenView<{ roster: string[] }>(current, true, { savedDay: true })
        return el('section', null, display.data?.roster[0])
    })
    expect(page.container.querySelector('section')?.textContent).toBe('Last season')
    act(() => { saveScreenView(screenScope('league', 'league', 'member'), { context: { ...context, today }, standings: [] }, '6') })
    expect(page.container.querySelector('section')?.textContent).toBe('')
    expect(page.getByRole('status').textContent).not.toContain('Oct 27')
})
