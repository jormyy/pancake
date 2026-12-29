// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DynastyTradeAnalysis, DynastyTradeTeamResult } from '@pancake/core'
import { TradeValueCard } from '@/components/trades/TradeValueCard'
import { TradeAnalysisSummary } from '@/components/trades/TradeAnalysisSummary'
import type { RoutedTradeItem, TradeRosterPlan, TradeRosterPreview } from '@/lib/trades'
import { rosterPlayer } from '@/tests/helpers/fixtures'

vi.mock('@/lib/supabase', () => ({ supabase: {} }))
afterEach(cleanup)

const participantName = (id: string) => id === 'home' ? 'Harbor' : id === 'away' ? 'Comets' : 'Suns'
const team = (memberId: string, valuesReceived: number, valuesSent: number, rosterSlotEffect = 0): DynastyTradeTeamResult => ({
    memberId, valuesReceived, valuesSent, rosterSlotEffect, packageEffect: 0, replacementEffect: 0,
    shortTermPoints: 0, longTermValue: valuesReceived - valuesSent, impact: valuesReceived - valuesSent + rosterSlotEffect,
})
const quote = (...teams: DynastyTradeTeamResult[]): DynastyTradeAnalysis => ({
    strategy: 'overall', assets: [], sources: [], confidence: 1, missingInputs: [], assumptions: [], teams,
})
const example = quote(team('home', 120, 100, -8), team('away', 100, 120))
const eli = rosterPlayer()
eli.players = { ...eli.players, display_name: 'Eli Brooks', injury_status: 'Out' }
const incoming = (playerId: string, playerName: string, fromTaxi = false): RoutedTradeItem => ({
    kind: 'player', playerId, playerName, fromTaxi, fromMemberId: 'away', toMemberId: 'home', position: 'SG', nbaTeam: 'BOS',
})
const clear: TradeRosterPlan = { dropPlayerIds: [], irPlayerIds: [], taxiPlayerIds: [] }
const preview: TradeRosterPreview = { memberId: 'home', teamName: 'Harbor', roster: [], drops: [], moves: [],
    limits: { active: 16, ir: 2, taxi: 2 }, reasons: [], error: null }
const proposal = { roster: [eli], incoming: [incoming('reed', 'Milo Reed')], plan: clear, preview }
const card = { analysis: example, myMemberId: 'home', participantIds: ['home', 'away'], participantName, empty: false, loading: false, proposal }

describe('approved proposal display: the estimate is separate from your plan at completion', () => {
    it('keeps 120 less 8 less 100 at +12 from Drop to IR, including while the roster rechecks', () => {
        const view = (plan: TradeRosterPlan, checking = false) => <TradeValueCard {...card}
            proposal={{ ...proposal, plan, preview: checking ? undefined : preview }} />
        const { getByText, container, rerender } = render(view({ ...clear, dropPlayerIds: [eli.players.id] }))
        const plan = getByText('Drop Eli Brooks').closest('[aria-live="polite"]')
        expect(plan?.getAttribute('aria-atomic')).toBe('true')
        expect(plan?.textContent).toBe('Your plan at completionDrop Eli Brooks')
        const estimate = () => {
            expect(getByText('Your estimated net')).toBeTruthy()
            expect(getByText('+12')).toBeTruthy()
            expect(getByText('You 112')).toBeTruthy()
            expect(getByText('Comets 100')).toBeTruthy()
            expect(getByText('Your total includes −8 for possible cuts. Your plan doesn’t change the estimate.')).toBeTruthy()
        }
        estimate()
        const ir: TradeRosterPlan = { ...clear, rosterMoves: [{ playerId: eli.players.id, destination: 'ir' }] }
        for (const checking of [true, false]) {
            rerender(view(ir, checking))
            expect(plan?.textContent).toBe('Your plan at completionMove Eli Brooks to IR')
            expect(container.textContent).not.toMatch(/Drop|wins? by|Pending/)
            estimate()
        }
    })

    it.each([
        { label: 'another leader', analysis: quote(team('away', 120, 100), team('home', 100, 120)), title: 'Comets’ estimated net', net: '+20' },
        { label: 'a negative leader', analysis: quote(team('home', 120, 100, -27.5), team('away', 100, 120)), title: 'Your estimated net', net: '−8' },
        { label: 'the 5% boundary', analysis: quote(team('home', 100, 95), team('away', 95, 100)), title: 'About even' },
        { label: 'a tie', analysis: quote(team('home', 100, 100), team('away', 100, 100)), title: 'About even' },
        { label: 'a gap rounding to zero', analysis: quote(team('home', 2.4, 2), team('away', 2, 2.4)), title: 'About even' },
    ])('keeps the existing comparison for $label', ({ analysis, title, net }) => {
        const { getByText, container } = render(<TradeValueCard {...card} analysis={analysis} />)
        expect(getByText(title)).toBeTruthy()
        if (net) expect(getByText(net)).toBeTruthy()
        if (!analysis.teams.some(row => row.rosterSlotEffect)) expect(container.textContent).not.toMatch(/possible cuts/)
        expect(container.textContent).not.toMatch(/wins? by|Your plan at completion/)
    })

    it('uses the matching roster check, not a deduction, suggestions or a third team’s plan', () => {
        const full = { ...preview, legal: false, reasons: [{ memberId: 'home', teamName: 'Harbor', rule: 'active_slots',
            message: '1 over roster limit', suggestedMoves: [{ action: 'drop', playerName: 'Eli Brooks', message: 'Drop Eli Brooks' }] }] }
        const other = { ...full, memberId: 'third', teamName: 'Suns', drops: [{ playerId: 'other', name: 'Sam Lee' }] }
        const view = (check?: TradeRosterPreview) => <TradeValueCard {...card} participantIds={['home', 'away', 'third']}
            analysis={quote(team('away', 110, 100), team('home', 100, 90), team('third', 90, 110))}
            proposal={{ ...proposal, preview: check }} />
        const { container, getByText, rerender } = render(view(other))
        expect(getByText('Pending')).toBeTruthy()
        expect(container.textContent).not.toMatch(/Sam Lee|Eli Brooks|No move chosen yet/)
        rerender(view(full))
        expect(getByText('No move chosen yet')).toBeTruthy()
        expect(container.textContent).not.toMatch(/Eli Brooks|possible cuts/)
        rerender(view(preview))
        expect(container.textContent).not.toContain('Your plan')
    })

    it('keeps explicit placements and missing names separate from mandatory Taxi and defaults, even offline', () => {
        const roster = rosterPlayer({ is_on_ir: true })
        roster.players = { ...roster.players, id: 'green', display_name: 'Ari Green' }
        const { container, getByText } = render(<TradeValueCard {...card} offline proposal={{ roster: [eli, roster],
            incoming: [incoming('reed', 'Milo Reed'), incoming('lee', 'Sam Lee', true), incoming('new', ''), incoming('fox', 'Alex Fox')],
            plan: { dropPlayerIds: [eli.players.id], rosterMoves: [{ playerId: 'green', destination: 'active' }],
                irPlayerIds: ['new'], taxiPlayerIds: ['reed', 'lee'] } }} />)
        expect(getByText('Drop Eli Brooks')).toBeTruthy()
        expect(getByText('Move Ari Green to Regular')).toBeTruthy()
        expect(getByText('Move Milo Reed to Taxi')).toBeTruthy()
        expect(getByText('Pending')).toBeTruthy()
        expect(container.textContent).not.toMatch(/Sam Lee|Alex Fox|estimated net|possible cuts/)
        expect(getByText('Estimate unavailable offline. Reconnect to refresh.')).toBeTruthy()
    })

    it('flags a newly blocked destination and does not present the previous quote as current', () => {
        const { getByText, container } = render(<TradeValueCard {...card} updating proposal={{ ...proposal,
            plan: { ...clear, irPlayerIds: ['reed'] }, preview: { ...preview, unavailableDestinations: { reed: { ir: 'Not eligible' } } } }} />)
        expect(getByText('Move Milo Reed to IR (unavailable)')).toBeTruthy()
        expect(getByText('Updating values…')).toBeTruthy()
        expect(container.textContent).not.toMatch(/estimated net|possible cuts|\+12/)
    })

    it('does not name a stale drop or guess between conflicting incoming destinations', () => {
        const plan = { dropPlayerIds: [eli.players.id], irPlayerIds: ['reed'], taxiPlayerIds: ['reed'] }
        const stale = { ...preview, reasons: [{ memberId: 'home', teamName: 'Harbor', rule: 'planned_move',
            playerId: eli.players.id, message: 'Not on roster', suggestedMoves: [] }] }
        const { getByText, container } = render(<TradeValueCard {...card} proposal={{ ...proposal, plan, preview: stale }} />)
        expect(getByText('Pending')).toBeTruthy()
        expect(container.textContent).not.toMatch(/Eli Brooks|Milo Reed/)
    })

    it('explains the breakdown only in proposal Details and keeps the comparison gap', () => {
        const { getByText, container } = render(<TradeAnalysisSummary proposal analysis={example} participantName={participantName} />)
        expect(getByText('Estimate breakdown')).toBeTruthy()
        expect(getByText('10.71% gap')).toBeTruthy()
        expect(getByText('Received 120 · Sent 100 · Est. cuts −8')).toBeTruthy()
        expect(getByText('Net +12')).toBeTruthy()
        expect(container.textContent).not.toContain('wins')
    })
})
