// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setSessionOwner } from '@/lib/session-cache-registry'
import { useRookieDraftRoomController } from '@/hooks/useRookieDraftRoomController'
import { RookiePreparation, RookiePreparationEntry } from '@/components/league/draft-room/RookiePreparation'
import type { RookieProspect, SnakePick } from '@/lib/rookieDraft'

const api = vi.hoisted(() => ({ read: vi.fn(), select: vi.fn(), roster: vi.fn(), change: vi.fn(), focus: true, league: {} as object }))
vi.mock('@/lib/supabase', () => ({ supabase: {} }))
vi.mock('@/lib/cache/screen-cache', () => ({ readScreenView: api.read, subscribeScreenContext: () => () => {}, latestScreenContext: () => ({ seasonId: 'season' }) }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => api.league }))
vi.mock('@/lib/navigation', () => ({ useIsFocused: () => api.focus, useRouter: () => ({ push: vi.fn() }) }))
vi.mock('@/lib/league-version', () => ({ subscribeLeagueVersion: () => () => {} }))
vi.mock('@/lib/rookieDraft', () => ({
    subscribeToRookieDraft: (_id: string, change: () => void) => { api.change.mockImplementation(change); return {} },
    unsubscribeFromRookieDraft: vi.fn(), makeRookieSelection: api.select, processExpiredSnakePick: vi.fn(),
}))
vi.mock('@/lib/roster', () => ({ getRoster: api.roster }))
vi.mock('@/lib/realtime', () => ({ reportRealtimeCleanup: vi.fn() }))
vi.mock('@/lib/persistent-cache', () => ({ readPersistentCache: () => null, writePersistentCache: vi.fn() }))

// Private rookie ranking must follow the complete class, not the visible search or the pick clock.
const owner = { accountId: 'manager', memberId: 'suns', leagueId: 'league', seasonId: 'season' }
const players: RookieProspect[] = ['Milo Grant', 'Noah Reed', 'Eli Park'].map((display_name, i) => ({
    id: ['milo', 'noah', 'eli'][i], display_name, nba_id: String(1642000 + i), position: ['PG', 'C', 'SF'][i], nba_team: 'BOS',
    draft_overall_pick: [3, 5, 8][i], draft_round: 1, taxi_eligible: true,
}))
const prepare = { draft: null, preparation: { ...owner, prospects: players, seasonYear: 2027,
    classStatus: { draftYear: 2026, state: 'complete', officialCount: 3, eligibleCount: 3, availableCount: 3 } } }
const room = () => {
    const nextPick: SnakePick = { overallPick: 1, memberId: 'suns', teamName: 'Suns', round: 1, pickInRound: 1,
        pickedAt: null, skippedAt: null, skipReason: null, player: null, timerExpiresAt: new Date(Date.now() + 60_000).toISOString() }
    return { draft: { id: 'rookies', leagueId: 'league', leagueSeasonId: 'season', isCurrentSeason: true, status: 'in_progress',
        draftType: 'snake', isMock: false, pickTimerSeconds: 60, timerExpiryBehavior: 'pause', startedAt: new Date().toISOString() },
        nextPick, picks: [nextPick], prospects: players, orders: [] }
}
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))
const prep = (props = owner) => <RookiePreparation {...props} onJoin={vi.fn()} />
const open = async () => { await act(async () => { render(prep()) }) }
let live: ReturnType<typeof useRookieDraftRoomController>
function Room({ draftId = 'rookies' }: { draftId?: string }) {
    live = useRookieDraftRoomController({ draftId, leagueId: owner.leagueId, memberId: owner.memberId, rosterSize: 12, taxiSlots: 2 })
    return null
}
const mountRoom = async (snapshot = room()) => {
    api.read.mockResolvedValue(snapshot)
    return act(async () => render(<Room />))
}
const select = () => act(async () => { await live.beginSelection(players[0]) })
beforeEach(() => {
    localStorage.clear()
    setSessionOwner(owner.accountId)
    api.focus = true
    api.read.mockReset().mockResolvedValue(prepare)
    api.roster.mockReset().mockResolvedValue([])
    api.select.mockReset()
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks() })

// PANC-631: React Compiler kept the account read at mount, so a replacement account got no shortlist.
it('gives a replacement account its own shortlist without a remount', async () => {
    const member = (id: string) => ({ current: { id }, currentLeague: { id: owner.leagueId }, membershipValidated: true })
    api.read.mockImplementation(async ({ memberId }: { memberId: string }) => ({ draft: null, preparation: { ...prepare.preparation, memberId } }))
    api.league = member(owner.memberId)
    const view = render(<RookiePreparationEntry />)
    await act(async () => { press('Rookie shortlist') })
    await act(async () => {
        setSessionOwner('replacement')
        api.league = member('jazz')
        view.rerender(<RookiePreparationEntry />)
    })
    await act(async () => { press('Rookie shortlist') })
    expect(api.read.mock.calls.at(-1)?.[0]).toMatchObject({ accountId: 'replacement', memberId: 'jazz' })
    press('Add Milo Grant to shortlist')
    expect(Object.keys(localStorage)).toEqual([`pancake-rookies:v1:${JSON.stringify(['replacement', 'jazz', owner.leagueId, owner.seasonId])}`])
})

it('ranks on device, keeps search separate and moves focus to a neighbor and then Browse', async () => {
    await open()
    for (const player of players) press(`Add ${player.display_name} to shortlist`)
    fireEvent.change(screen.getByLabelText('Search prospects'), { target: { value: 'Eli' } })
    press('Show shortlist, 3 available')
    press('Move Eli Park up')
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Move Eli Park up')
    press('Remove Eli Park from shortlist')
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Remove Noah Reed from shortlist')
    press('Remove Noah Reed from shortlist'); press('Remove Milo Grant from shortlist')
    expect(document.activeElement?.textContent).toBe('Browse prospects')
    press('Browse prospects')
    expect(screen.getByLabelText('Search prospects')).toHaveProperty('value', '')
    expect(api.read).toHaveBeenCalledOnce()
})

it('does not describe an older or mismatched preparation read as an empty list', async () => {
    api.read.mockResolvedValueOnce({ draft: null }).mockResolvedValueOnce({ preparation: { ...prepare.preparation, memberId: 'other' } })
    await open()
    expect(screen.queryByText('No prospects available')).toBeNull()
    await act(async () => { press(/Retry/) })
    expect(screen.queryByText('Milo Grant')).toBeNull()
    await act(async () => { press(/Retry/) })
    expect(screen.getByText('Milo Grant')).toBeTruthy()
})

it('never shows a previous account, league, season or membership’s private rankings', async () => {
    await open(); press('Add Milo Grant to shortlist'); cleanup()
    for (const key of Object.keys(owner)) {
        const other = { ...owner, [key]: 'replacement' }
        setSessionOwner(other.accountId)
        api.read.mockResolvedValue({ draft: null, preparation: { ...prepare.preparation, ...other } })
        await act(async () => { render(prep(other)) })
        expect(screen.getByRole('button', { name: 'Show shortlist, 0 available' })).toBeTruthy()
        cleanup()
    }
})

it('keeps a failed save until Retry and never overwrites an unreadable list', async () => {
    await open()
    const store = window.localStorage
    const storage = vi.spyOn(window, 'localStorage', 'get').mockReturnValue(new Proxy(store, {
        get(target, field) {
            if (field === 'setItem') return () => { throw new Error('Quota exceeded') }
            return Reflect.get(target, field)
        },
    }))
    press('Add Milo Grant to shortlist')
    expect(screen.getByText('Only saved until you leave.')).toBeTruthy()
    storage.mockRestore()
    press(/Only saved/); cleanup()
    const key = localStorage.key(0)!
    await open(); expect(screen.getByRole('button', { name: 'Move Milo Grant up' })).toBeTruthy(); cleanup()
    localStorage.setItem(key, '{')
    await open()
    expect(screen.queryByRole('button', { name: 'Add Milo Grant to shortlist' })?.hasAttribute('disabled') ?? true).toBe(true)
    expect(localStorage.getItem(key)).toBe('{')
})

it('binds preparation once, protects hidden slots on a pause, and restores them on a correction', async () => {
    await open(); for (const player of players) press(`Add ${player.display_name} to shortlist`); cleanup()
    const snapshot = room()
    snapshot.draft.isMock = true
    const view = await mountRoom(snapshot)
    expect(live.shortlist).toBeNull()
    const real = room(); api.read.mockResolvedValue(real)
    await act(async () => { await live.refresh(); live.setQuery('Eli') })
    expect(live.shortlist?.visible.map(p => p.id)).toEqual(['milo', 'noah', 'eli'])
    expect(live.prospects.map(p => p.id)).toEqual(['eli'])
    const paused = { ...real, draft: { ...real.draft, status: 'paused' }, prospects: [players[0], players[2]] }
    api.read.mockResolvedValue(paused)
    await act(async () => { await live.refresh() }); await select()
    expect(live.selection).toBeNull()
    act(() => { live.shortlist?.edit('eli', 'up') })
    api.read.mockResolvedValue(real); await act(async () => { await live.refresh() })
    expect(live.shortlist?.visible.map(p => p.id)).toEqual(['eli', 'noah', 'milo'])
    api.read.mockResolvedValue({ ...real, draft: { ...real.draft, id: 'another' } })
    await act(async () => { view.rerender(<Room draftId="another" />) })
    expect(live.shortlist?.visible).toEqual([])
})

it('blocks edits and selections immediately, rejects an old read and retries without using the search', async () => {
    vi.useFakeTimers()
    const snapshot = room()
    await mountRoom(snapshot)
    const hold = Promise.withResolvers<typeof snapshot>()
    api.read.mockReturnValueOnce(hold.promise).mockResolvedValue({ ...snapshot, prospects: players.slice(1) })
    const old = live.shortlist
    act(() => { live.setQuery('Milo'); api.change() })
    expect(live.actionsReady).toBe(false)
    await act(async () => { await vi.advanceTimersByTimeAsync(300); api.change(); hold.resolve(snapshot) })
    act(() => { old?.edit('milo', 'add') }); await select()
    expect(live.selection).toBeNull(); expect(live.shortlist?.visible).toEqual([])
    expect(live.prospects).toEqual([])
    expect(api.read.mock.calls.every(([scope]) => !('query' in scope.params))).toBe(true)
})

it.each(['reset', 'trade', 'expired', 'taken', 'ineligible', 'pause'])('requires a new selection after %s even when the same slot comes back', async change => {
    vi.useFakeTimers()
    const snapshot = room()
    await mountRoom(snapshot); await select()
    const original = live.confirmSelection
    const changed = structuredClone(snapshot)
    if (change === 'trade') changed.nextPick.memberId = 'comets'
    if (change === 'reset') changed.nextPick.timerExpiresAt = new Date(Date.now() + 65_000).toISOString()
    if (change === 'taken') changed.picks[0].player = { id: 'milo', displayName: 'Milo Grant', nbaId: null, nbaTeam: 'BOS', position: 'PG' }
    if (change === 'ineligible') changed.prospects = players.slice(1)
    if (change === 'pause') changed.draft.status = 'paused'
    if (change === 'expired') vi.setSystemTime(Date.now() + 61_000)
    api.read.mockResolvedValueOnce(changed)
    await act(async () => { await live.refresh() })
    await act(async () => { await live.refresh() })
    await act(async () => { await original(); await live.confirmSelection() })
    expect(api.select).not.toHaveBeenCalled()
    expect(live.selection?.invalid).toBeTruthy()
})

it('keeps one request through a concurrent refresh and accepts only a submitted pick from the board', async () => {
    const snapshot = room()
    await mountRoom(snapshot); await select()
    const sent = live.selection?.requestId
    const result = Promise.withResolvers<unknown>()
    api.select.mockReturnValue(result.promise)
    let first!: Promise<void>
    act(() => { first = live.confirmSelection(); api.change(); void live.confirmSelection() })
    expect(api.select).toHaveBeenCalledExactlyOnceWith('rookies', expect.objectContaining({ playerId: 'milo', requestId: sent }))
    const made = structuredClone(snapshot)
    made.picks[0].player = { id: 'milo', displayName: 'Milo Grant', nbaId: null, nbaTeam: 'BOS', position: 'PG' }
    api.read.mockResolvedValue({ ...made, nextPick: null })
    await act(async () => { result.reject(new Error('Network request failed')); await first })
    expect(live.selectionOutcome?.playerName).toBe('Milo Grant')
    expect(api.select).toHaveBeenCalledOnce()
})

it('keeps the same uncertain request until board verification, without retrying automatically', async () => {
    await mountRoom(); await select()
    const sent = live.selection?.requestId
    api.select.mockRejectedValueOnce(new Error('Network request failed'))
    api.read.mockRejectedValueOnce(new Error('Board unavailable'))
    await act(async () => { await live.confirmSelection() })
    expect(live.actionsReady).toBe(false)
    await act(async () => { await live.confirmSelection(); await live.refresh() })
    expect(api.select).toHaveBeenCalledOnce()
    expect(live.selection?.requestId).toBe(sent)
})

it('discards a reply after navigating away and back to the same draft', async () => {
    const view = await mountRoom(); await select()
    const reply = Promise.withResolvers<unknown>()
    api.select.mockReturnValueOnce(reply.promise)
    let sent!: Promise<void>
    act(() => { sent = live.confirmSelection() })
    for (const focused of [false, true]) await act(async () => { api.focus = focused; view.rerender(<Room />) })
    await act(async () => { reply.resolve({ pick: { overall_pick: 1 } }); await sent })
    expect(live.selectionOutcome).toBeNull()
    expect(live.selection).toBeNull()
})

it('labels unavailable targets without losing their rank when the class has not loaded', async () => {
    await open(); press('Add Milo Grant to shortlist'); cleanup()
    api.read.mockResolvedValueOnce({ draft: null, preparation: { ...prepare.preparation, prospects: [],
        classStatus: { ...prepare.preparation.classStatus, eligibleCount: 0, availableCount: 0, state: 'not_imported' } } })
    await open()
    expect(screen.getByText('None of your targets are available.')).toBeTruthy()
    expect(screen.getByText('The 2026 NBA draft class is not imported yet')).toBeTruthy()
    press('Browse prospects')
    expect(screen.getByText('The draft class is not available yet')).toBeTruthy()
    cleanup(); await open()
    expect(screen.getByRole('button', { name: 'Move Milo Grant down' })).toBeTruthy()
})

it('offers the real room instead of editing a class after the draft opens', async () => {
    const join = vi.fn()
    api.read.mockResolvedValueOnce({ preparation: null, draft: room().draft })
    await act(async () => { render(<RookiePreparation {...owner} onJoin={join} />) })
    expect(screen.queryByLabelText('Search prospects')).toBeNull()
    expect(join).not.toHaveBeenCalled()
    press('Join Rookie Draft')
    expect(join).toHaveBeenCalledExactlyOnceWith('rookies')
})

it('ignores an old row callback after the eligible pool changes', async () => {
    const snapshot = room()
    await mountRoom(snapshot)
    const old = live.shortlist
    api.read.mockResolvedValueOnce({ ...snapshot, prospects: players.slice(1) })
    await act(async () => { await live.refresh() })
    act(() => { old?.edit('milo', 'add') })
    expect(live.shortlist?.ids).toEqual([])
})

it('blocks a truncated or duplicate class instead of admitting picks from a partial read', async () => {
    const snapshot = room()
    await mountRoom(snapshot)
    api.read.mockResolvedValueOnce({ ...snapshot, prospects: [players[0], players[0]] })
    await act(async () => { await live.refresh() })
    expect(live.actionsReady).toBe(false)
    expect(live.prospects).toHaveLength(3)
    api.read.mockResolvedValueOnce({ ...snapshot, prospects: players.slice(1), classStatus: prepare.preparation.classStatus })
    await act(async () => { await live.refresh() })
    expect(live.actionsReady).toBe(false)
    await act(async () => { await live.refresh() })
    expect(live.actionsReady).toBe(true)
})

it('keeps a successful reply during a catch-up, without crediting a later reset', async () => {
    const snapshot = room()
    await mountRoom(snapshot); await select()
    const reply = Promise.withResolvers<unknown>()
    api.select.mockReturnValueOnce(reply.promise)
    let sent!: Promise<void>
    act(() => { sent = live.confirmSelection(); api.change() })
    const made = structuredClone(snapshot)
    made.picks[0].player = { id: 'milo', displayName: 'Milo Grant', nbaId: null, nbaTeam: 'BOS', position: 'PG' }
    api.read.mockResolvedValueOnce({ ...made, nextPick: null })
    await act(async () => { reply.resolve({ pick: { overall_pick: 1 } }); await sent })
    expect(live.selectionOutcome?.playerName).toBe('Milo Grant')
    expect(live.picking).toBe(false)
    await act(async () => { await live.refresh() })
    expect(live.selectionOutcome).toBeNull()
})

it('checks the roster after foregrounding a lost pick before allowing the same request again', async () => {
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    const change = (state: DocumentVisibilityState) => {
        visibility.mockReturnValue(state)
        document.dispatchEvent(new Event('visibilitychange'))
    }
    await mountRoom(); await select()
    const requestId = live.selection?.requestId
    const response = Promise.withResolvers<unknown>()
    api.select.mockReturnValueOnce(response.promise)
    let sent!: Promise<void>
    act(() => { sent = live.confirmSelection(); change('hidden') })
    await act(async () => { response.reject(new TypeError('Connection lost')); await sent })
    expect(live.actionsReady).toBe(false)
    expect(api.roster).toHaveBeenCalledOnce()
    const roster = Promise.withResolvers<unknown[]>()
    api.roster.mockReturnValueOnce(roster.promise)
    await act(async () => { change('visible') })
    await act(async () => { await live.confirmSelection() })
    expect(api.select).toHaveBeenCalledOnce()
    await act(async () => { roster.resolve([]) })
    api.select.mockResolvedValueOnce({ pick: { overall_pick: 1 } })
    await act(async () => { await live.confirmSelection() })
    expect(api.select).toHaveBeenCalledTimes(2)
    expect(api.select.mock.calls[1][1]).toMatchObject({ requestId, playerId: 'milo' })
})
