// @vitest-environment happy-dom
import './helpers/native-component-mocks'
import React from 'react'
import { act, fireEvent, render, type RenderResult } from '@testing-library/react'
import { labelOf, findByLabel, pressables, press, a11yState } from '@/tests/helpers/dom-tree'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { tradeDraft } from '@/lib/trade-draft'
import { createMultiTeamTradeState, multiTeamTradeReducer, buildMultiTeamTradeItems } from '@/lib/multi-team-trade-state'
import type { TradeParticipantView } from '@/lib/trade-ui-model'
import { TradeRosterPlanEditor } from '@/components/trades/TradeRosterPlanEditor'
import { rosterPlayer } from './helpers/fixtures'
import type { TradeItem, TradeRosterPlan, TradeRosterPreview } from '@/lib/trades'
import { instancesOf } from '@/tests/helpers/component-spy'
vi.mock('@/components/roster/RosterItems', async importOriginal => {
    const original = await importOriginal<typeof import('@/components/roster/RosterItems')>()
    const { spyComponent } = await import('@/tests/helpers/component-spy')
    return { ...original, RosterPlayerRow: spyComponent('RosterPlayerRow', original.RosterPlayerRow) }
})

const incoming: Extract<TradeItem, { kind: 'player' }>[] = [{ kind: 'player', playerId: 'incoming', playerName: 'Incoming player', position: 'PG', nbaTeam: 'BOS', injuryStatus: 'Out' }]
const emptyPlan: TradeRosterPlan = { taxiPlayerIds: [], irPlayerIds: [], dropPlayerIds: [] }
let renderer: RenderResult | null = null

afterEach(async () => {
    if (renderer) await act(async () => renderer?.unmount())
    renderer = null
})

describe('trade roster plan', () => {
    it('disables ineligible destinations without repeating rule sentences', async () => {
        const unavailableDestinations = { incoming: {
            ir: 'IR requires an Out or IR designation.',
            taxi: 'Taxi requires a rookie or fewer than 65 known career games.',
        } }
        await act(async () => { renderer = render(React.createElement(TradeRosterPlanEditor, {
            incoming, roster: [], value: emptyPlan, onChange: vi.fn(), unavailableDestinations,
        })) })
        expect((findByLabel(renderer!.baseElement, 'Incoming player: ir') as HTMLButtonElement).disabled).toBe(true)
        expect((findByLabel(renderer!.baseElement, 'Incoming player: taxi') as HTMLButtonElement).disabled).toBe(true)
        expect(renderer!.baseElement.textContent).not.toContain(unavailableDestinations.incoming.ir)
        expect(renderer!.baseElement.textContent).not.toContain(unavailableDestinations.incoming.taxi)
    })

    it('disables Taxi for an existing rookie even when the preview allows it', async () => {
        const onChange = vi.fn()
        const existing = rosterPlayer()
        existing.players = { ...existing.players, years_exp: 0, career_regular_season_games: 0 }
        await act(async () => { renderer = render(React.createElement(TradeRosterPlanEditor, {
            incoming: [], roster: [existing], value: emptyPlan, onChange,
        })) })
        const taxi = findByLabel(renderer!.baseElement, 'Player A: taxi')
        expect((taxi as HTMLButtonElement).disabled).toBe(true)
        expect(String(taxi.className).split(' ')).toContain('unavailable')
        await act(async () => press(taxi))
        expect(onChange).not.toHaveBeenCalled()
    })

    it.each([
        [0, null, false],
        [3, 64, false],
        [3, 65, true],
        [3, null, true],
    ])('uses shared Taxi eligibility for incoming players: experience %s, games %s', async (yearsExp, careerGames, disabled) => {
        await act(async () => { renderer = render(React.createElement(TradeRosterPlanEditor, {
            incoming: [{ ...incoming[0], yearsExp, careerGames }], roster: [], value: emptyPlan, onChange: vi.fn(),
        })) })
        expect((findByLabel(renderer!.baseElement, 'Incoming player: taxi') as HTMLButtonElement).disabled).toBe(disabled)
    })

    it.each([['Out', false], ['IR', false], ['DTD', true], [null, true]])('uses shared IR eligibility for %s', async (injuryStatus, disabled) => {
        await act(async () => { renderer = render(React.createElement(TradeRosterPlanEditor, {
            incoming: [{ ...incoming[0], injuryStatus }], roster: [], value: emptyPlan, onChange: vi.fn(),
        })) })
        expect((findByLabel(renderer!.baseElement, 'Incoming player: ir') as HTMLButtonElement).disabled).toBe(disabled)
    })

    it('uses roster averages and incoming trade statistics', async () => {
        await act(async () => { renderer = render(React.createElement(TradeRosterPlanEditor, {
            incoming: [{ ...incoming[0], avgFantasyPoints: 27, avgMinutesPlayed: 25.1 }], roster: [rosterPlayer()],
            value: emptyPlan, onChange: vi.fn(), avgMap: new Map([['player-a', 42]]),
            avgStatsMap: new Map([['player-a', { avg_minutes_played: 31.5 }]]),
        })) })
        const text = renderer!.baseElement.textContent
        for (const value of ['42.0 FP', '31.5', '27.0 FP', '25.1']) expect(text).toContain(value)
    })

    it('shows drop choices directly and saves the selected drop', async () => {
        const onChange = vi.fn()
        await act(async () => { renderer = render(React.createElement(TradeRosterPlanEditor, {
            incoming, roster: [rosterPlayer()], value: emptyPlan, onChange,
        })) })
        await act(async () => press(findByLabel(renderer!.baseElement, 'Drop Player A at completion')))
        expect(onChange).toHaveBeenCalledWith({ ...emptyPlan, dropPlayerIds: ['player-a'], rosterMoves: [] })
        expect(renderer!.baseElement.textContent).not.toContain('requires')
    })

    it('keeps existing drops visible and preserves them when changing placement', async () => {
        const onChange = vi.fn()
        await act(async () => { renderer = render(React.createElement(TradeRosterPlanEditor, {
            incoming, roster: [rosterPlayer()], value: { ...emptyPlan, dropPlayerIds: ['player-a'] }, onChange,
        })) })
        expect(a11yState(findByLabel(renderer!.baseElement, 'Drop Player A at completion')).checked).toBe(true)
        await act(async () => press(findByLabel(renderer!.baseElement, 'Incoming player: ir')))
        expect(onChange).toHaveBeenCalledWith({ taxiPlayerIds: [], irPlayerIds: ['incoming'], dropPlayerIds: ['player-a'] })
    })

    it('keeps an incoming taxi player on taxi without unusable placement controls', async () => {
        const onChange = vi.fn()
        await act(async () => { renderer = render(React.createElement(TradeRosterPlanEditor, {
            incoming: [{ ...incoming[0], fromTaxi: true, yearsExp: 0, nbaDraftNumber: 1 }],
            roster: [], value: emptyPlan, onChange,
        })) })
        expect((findByLabel(renderer!.baseElement, 'Incoming player: active') as HTMLButtonElement).disabled).toBe(true)
        expect((findByLabel(renderer!.baseElement, 'Incoming player: ir') as HTMLButtonElement).disabled).toBe(true)
        expect(a11yState(findByLabel(renderer!.baseElement, 'Incoming player: taxi')).checked).toBe(true)
        expect(onChange).not.toHaveBeenCalled()
    })

    it('disables placements without available slots', async () => {
        await act(async () => { renderer = render(React.createElement(TradeRosterPlanEditor, {
            incoming: [{ ...incoming[0], yearsExp: 0, nbaDraftNumber: 1 }],
            roster: [], value: emptyPlan, onChange: vi.fn(), allowIR: false, allowTaxi: false,
        })) })
        expect((findByLabel(renderer!.baseElement, 'Incoming player: ir') as HTMLButtonElement).disabled).toBe(true)
        expect((findByLabel(renderer!.baseElement, 'Incoming player: taxi') as HTMLButtonElement).disabled).toBe(true)
    })

    it('does not save an unchanged placement', async () => {
        const onChange = vi.fn()
        await act(async () => { renderer = render(React.createElement(TradeRosterPlanEditor, {
            incoming, roster: [], value: emptyPlan, onChange,
        })) })
        await act(async () => press(findByLabel(renderer!.baseElement, 'Incoming player: active')))
        expect(onChange).not.toHaveBeenCalled()
    })

    it('allows an eligible active rookie to enter and leave taxi', async () => {
        const onChange = vi.fn()
        const props = { incoming: [{ ...incoming[0], yearsExp: 0, nbaDraftNumber: 1 }], roster: [], value: emptyPlan, onChange }
        await act(async () => { renderer = render(React.createElement(TradeRosterPlanEditor, props)) })
        await act(async () => press(findByLabel(renderer!.baseElement, 'Incoming player: taxi')))
        expect(onChange).toHaveBeenLastCalledWith({ ...emptyPlan, taxiPlayerIds: ['incoming'] })
        const taxiPlan = { ...emptyPlan, taxiPlayerIds: ['incoming'] }
        await act(async () => { renderer!.rerender(React.createElement(TradeRosterPlanEditor, { ...props, value: taxiPlan })) })
        await act(async () => press(findByLabel(renderer!.baseElement, 'Incoming player: active')))
        expect(onChange).toHaveBeenLastCalledWith(emptyPlan)
    })

    it('disables inactive slots for an ineligible player', async () => {
        await act(async () => { renderer = render(React.createElement(TradeRosterPlanEditor, {
            incoming: [{ ...incoming[0], injuryStatus: null }], roster: [], value: emptyPlan, onChange: vi.fn(),
            unavailableDestinations: { incoming: { ir: 'IR requires Out.', taxi: 'Taxi requires eligibility.' } },
        })) })
        expect((findByLabel(renderer!.baseElement, 'Incoming player: active') as HTMLButtonElement).disabled).toBe(false)
        expect((findByLabel(renderer!.baseElement, 'Incoming player: ir') as HTMLButtonElement).disabled).toBe(true)
        expect((findByLabel(renderer!.baseElement, 'Incoming player: taxi') as HTMLButtonElement).disabled).toBe(true)
        expect(a11yState(findByLabel(renderer!.baseElement, 'Incoming player: active')).checked).toBe(true)
    })

})

it('orders draft incoming players by value and stable keys without reordering existing roster rows', async () => {
    let state = createMultiTeamTradeState('me')
    state = multiTeamTradeReducer(state, { type: 'set-participants', actorMemberId: 'me', participantIds: ['me', 'them'] })
    const players = [
        { id: 'missing-z', name: 'Z missing', value: null },
        { id: 'low', name: 'Low', value: 100 },
        { id: 'tie-z', name: 'Tie', value: 800 },
        { id: 'high', name: 'High', value: 900 },
        { id: 'missing-a', name: 'A missing', value: null },
        { id: 'tie-a', name: 'Tie', value: 800 },
        { id: 'alpha', name: 'Alpha', value: 800 },
    ]
    for (const player of players) state = multiTeamTradeReducer(state, { type: 'select-asset', memberId: 'them', asset: 'player', assetId: player.id })
    const roster = players.map(player => {
        const row = rosterPlayer()
        return { ...row, tradeValue: player.value, players: { ...row.players, id: player.id, display_name: player.name } }
    })
    const participants: TradeParticipantView[] = ['me', 'them'].map(memberId => ({
        memberId, roster: memberId === 'them' ? roster : [], picks: [], destinationIds: [memberId === 'me' ? 'them' : 'me'],
        defaultDestinationId: memberId === 'me' ? 'them' : 'me', selectedPlayerIds: new Set(memberId === 'them' ? players.map(player => player.id) : []),
        selectedPickIds: new Set(), playerDestinationIds: {}, pickDestinationIds: {}, faabInputs: {},
    }))
    const draft = tradeDraft({ items: buildMultiTeamTradeItems(state, false), participants, memberId: 'me', participantName: id => id,
        notes: '', expiresAt: null, avgMap: new Map(), avgStatsMap: new Map() })
    const incoming = draft.routedItems.filter(item => item.toMemberId === 'me')
    const existing = [rosterPlayer(), rosterPlayer()]
    existing[0].players = { ...existing[0].players, id: 'existing-z', display_name: 'Z existing' }
    existing[1].players = { ...existing[1].players, id: 'existing-a', display_name: 'A existing' }
    await act(async () => { renderer = render(React.createElement(TradeRosterPlanEditor, {
        incoming, roster: existing, value: emptyPlan, onChange: vi.fn(),
    })) })
    const rows = instancesOf('RosterPlayerRow').map(row => row.props.item.players.id)
    expect(rows).toEqual(['existing-z', 'existing-a', 'high', 'alpha', 'tie-a', 'tie-z', 'low', 'missing-a', 'missing-z'])
    expect(incoming.map(item => item.kind === 'player' ? item.playerId : '')).toEqual(players.map(player => player.id))
    expect(existing.map(row => row.players.id)).toEqual(['existing-z', 'existing-a'])
})

it('keeps lock explanations and roster choices outside the player stats target', async () => {
    const player = rosterPlayer({ assetLocks: [{ assetKind: 'player', assetId: 'player-a', sourceKind: 'trade', sourceId: 'offer', reason: 'Pending trade' }] })
    await act(async () => { renderer = render(React.createElement(TradeRosterPlanEditor, {
        incoming: [], roster: [player], value: emptyPlan, onChange: vi.fn(), unavailableMoves: { 'player-a': 'Pending trade' },
    })) })
    const targets = pressables(renderer!.baseElement)
    expect(targets.some(target => labelOf(target) === 'Locked by a pending trade')).toBe(true)
    // No press target sits inside another.
    for (const target of targets) expect(pressables(target)).toHaveLength(0)
    expect(targets.find(target => labelOf(target) === 'Open Player A')?.tagName).toBe('BUTTON')
})

it('keeps keyboard focus on the chosen destination after section moves and legality checks settle', async () => {
    const outPlayer = rosterPlayer()
    outPlayer.players = { ...outPlayer.players, injury_status: 'Out' }
    const rookieIncoming: Extract<TradeItem, { kind: 'player' }> = {
        ...incoming[0], yearsExp: 0, careerGames: 0, injuryStatus: null,
    }
    const preview = (tag: string): TradeRosterPreview => ({
        memberId: 'me', teamName: tag, limits: { active: 16, ir: 2, taxi: 2 },
        roster: [], drops: [], moves: [], legal: true, error: null, reasons: [],
    })
    let setHarnessState!: (next: { plan?: TradeRosterPlan; disabled?: boolean; check?: TradeRosterPreview }) => void
    function Harness() {
        const [state, setState] = React.useState<{ plan: TradeRosterPlan; disabled: boolean; check?: TradeRosterPreview }>({
            plan: emptyPlan, disabled: false, check: preview('initial'),
        })
        setHarnessState = next => setState(current => ({ ...current, ...next }))
        return React.createElement('div', null,
            React.createElement('div', { 'aria-live': 'polite', 'data-testid': 'plan-summary' }, JSON.stringify(state.plan)),
            React.createElement('button', { type: 'button', 'aria-label': 'Close trade review' }, 'Close'),
            React.createElement(TradeRosterPlanEditor, {
                incoming: [rookieIncoming], roster: [outPlayer], value: state.plan, preview: state.check, disabled: state.disabled,
                onChange: plan => setState(current => ({ ...current, plan })),
            }),
        )
    }
    await act(async () => { renderer = render(React.createElement(Harness)) })

    const activateWithKeyboard = async (label: string, withDisabledCycle: boolean, settledTag: string) => {
        const choice = findByLabel(renderer!.baseElement, label) as HTMLButtonElement
        await act(async () => {
            choice.focus()
            fireEvent.click(choice, { detail: 0 })
        })
        if (withDisabledCycle) {
            await act(async () => setHarnessState({ disabled: true, check: undefined }))
            await act(async () => setHarnessState({ disabled: false, check: preview(settledTag) }))
        } else {
            await act(async () => setHarnessState({ check: preview(settledTag) }))
        }
        const moved = findByLabel(renderer!.baseElement, label) as HTMLButtonElement
        expect(document.activeElement).toBe(moved)
        expect(a11yState(moved).checked).toBe(true)
    }

    await activateWithKeyboard('Drop Player A at completion', true, 'after-drop')
    await activateWithKeyboard('Player A: ir', true, 'after-ir')
    await activateWithKeyboard('Player A: active', true, 'after-active')
    await activateWithKeyboard('Incoming player: taxi', false, 'after-taxi')

    // Moving focus elsewhere while a legality check is pending must not steal focus back.
    const dropAgain = findByLabel(renderer!.baseElement, 'Drop Player A at completion') as HTMLButtonElement
    await act(async () => {
        dropAgain.focus()
        fireEvent.click(dropAgain, { detail: 0 })
    })
    await act(async () => setHarnessState({ disabled: true, check: undefined }))
    const close = findByLabel(renderer!.baseElement, 'Close trade review') as HTMLButtonElement
    await act(async () => { close.focus() })
    await act(async () => setHarnessState({ disabled: false, check: preview('after-manual-focus') }))
    expect(document.activeElement).toBe(close)
})

it('does not scroll to the relocated player when chosen by pointer click', async () => {
    const outPlayer = rosterPlayer()
    outPlayer.players = { ...outPlayer.players, injury_status: 'Out' }
    const preview = (tag: string): TradeRosterPreview => ({
        memberId: 'me', teamName: tag, limits: { active: 16, ir: 2, taxi: 2 },
        roster: [], drops: [], moves: [], legal: true, error: null, reasons: [],
    })
    let setHarnessState!: (next: { plan?: TradeRosterPlan; disabled?: boolean; check?: TradeRosterPreview }) => void
    function Harness() {
        const [state, setState] = React.useState<{ plan: TradeRosterPlan; disabled: boolean; check?: TradeRosterPreview }>({
            plan: emptyPlan, disabled: false, check: preview('initial'),
        })
        setHarnessState = next => setState(current => ({ ...current, ...next }))
        return React.createElement(TradeRosterPlanEditor, {
            incoming: [], roster: [outPlayer], value: state.plan, preview: state.check, disabled: state.disabled,
            onChange: plan => setState(current => ({ ...current, plan })),
        })
    }
    const scrollIntoView = vi.fn()
    const descriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView')
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: scrollIntoView })
    try {
        await act(async () => { renderer = render(React.createElement(Harness)) })
        const drop = findByLabel(renderer!.baseElement, 'Drop Player A at completion') as HTMLButtonElement
        await act(async () => {
            // Browsers like Chrome and Firefox focus a button on pointer press before firing click with detail >= 1.
            drop.focus()
            fireEvent.click(drop, { detail: 1 })
        })
        await act(async () => setHarnessState({ disabled: true, check: undefined }))
        await act(async () => setHarnessState({ disabled: false, check: preview('after-pointer-drop') }))
        expect(scrollIntoView).not.toHaveBeenCalled()
    } finally {
        if (descriptor) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', descriptor)
        else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
    }
})
