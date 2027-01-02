// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { MatchupPlayerSheet } from '@/components/player/MatchupPlayerSheet'
import type { LineupPlayer } from '@/lib/lineup'
import { getRosterStatsMaps } from '@/lib/roster-stats'

vi.mock('@/lib/supabase', () => ({ supabase: {} }))
vi.mock('@/lib/roster-stats', () => ({ getRosterStatsMaps: vi.fn() }))

const player = (playerId: string) => ({ rosterPlayerId: `r-${playerId}`, playerId, displayName: `Player ${playerId}`, position: 'SG', eligiblePositions: ['SG'],
    nbaTeam: 'LAL', injuryStatus: null, nbaId: null }) as unknown as LineupPlayer
const lineup = (starter: string, bench: string) => ({ starters: [{ slotType: 'PG', slotIndex: 0, player: player(starter) }, { slotType: 'SG', slotIndex: 0, player: null }],
    bench: [player(bench)], benchSlots: 1, ir: [], taxi: [] })
const card = (open: LineupPlayer | null) => <MatchupPlayerSheet player={open} lineups={[lineup('mine', 'mine-bench'), lineup('theirs', 'theirs-bench'), null]}
    leagueId="league" onOpenPage={() => {}} onClose={() => {}} />
const text = () => screen.getByRole('dialog').textContent
const averages = { avgMap: new Map([['mine', 38.4]]), avgStatsMap: new Map() }

afterEach(() => { cleanup(); vi.clearAllMocks() })

it('never shows an average as zero while it loads or after it fails', async () => {
    let fail!: (error: Error) => void
    vi.mocked(getRosterStatsMaps).mockReturnValueOnce(new Promise((_, reject) => { fail = reject }))
    await act(async () => { render(card(player('mine'))) })
    expect(text()).toContain('Loading averages…')
    expect(text()).not.toContain('0.0')

    await act(async () => fail(new Error('offline')))
    expect(text()).not.toMatch(/0\.0|Loading/)

    vi.mocked(getRosterStatsMaps).mockResolvedValue(averages)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Failed to load player averages. Tap to retry.' })) })
    expect(text()).toContain('38.4 FP')
    expect(text()).not.toMatch(/Loading|Failed/)
})

it('reads the averages of both lineups together, whichever player opens first', async () => {
    vi.mocked(getRosterStatsMaps).mockResolvedValue(averages)
    const view = render(card(player('theirs')))
    await act(async () => view.rerender(card(null)))
    await act(async () => view.rerender(card(player('mine'))))
    const reads = vi.mocked(getRosterStatsMaps).mock.calls.map(([ids]) => [...new Set(ids)].sort())
    expect(reads).toEqual([['mine', 'mine-bench', 'theirs', 'theirs-bench'], ['mine', 'mine-bench', 'theirs', 'theirs-bench']])
    expect(text()).toContain('38.4 FP')
})
