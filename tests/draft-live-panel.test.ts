// @vitest-environment happy-dom
import React from 'react'
import { act, render, type RenderResult } from '@testing-library/react'
import { elements, findByTestId, findByLabel, textHosts, hostParent } from '@/tests/helpers/dom-tree'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AuctionLivePanel } from '@/components/league/draft-room/AuctionLivePanel'
import { formatCountdown } from '@/lib/format'
import { TextField } from '@/components/ui/TextField'
import { instanceOf, instancesOf } from '@/tests/helpers/component-spy'
vi.mock('@/components/ui/TextField', async importOriginal => {
    const original = await importOriginal<typeof import('@/components/ui/TextField')>()
    const { spyComponent } = await import('@/tests/helpers/component-spy')
    return { ...original, TextField: spyComponent('TextField', original.TextField) }
})
vi.mock('@/hooks/use-league-timezone', () => ({ useLeagueTimezone: () => 'America/Los_Angeles' }))

vi.mock('@/components/Avatar', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Avatar: mockHost('Avatar') }) })
vi.mock('@/components/TaxiAcquisitionChoice', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ TaxiAcquisitionChoice: mockHost('TaxiAcquisitionChoice') }) })
vi.mock('@/components/Motion', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ PressButton: mockHost('PressButton') }) })
vi.mock('@/lib/shared/api', () => ({ API_URL: 'http://127.0.0.1:57121/functions/v1/api' }))

type Controller = React.ComponentProps<typeof AuctionLivePanel>['controller']
let screen: RenderResult
let controller: Controller
const tree = () => React.createElement(AuctionLivePanel, { controller: { ...controller }, memberId: 'me', compact: false })
beforeEach(() => {
    controller = {
        state: {
            draft: { status: 'in_progress', isMock: false }, activeBids: [],
            openNomination: { currentBidAmount: 1, currentBidderId: 'other', nominatingMemberId: 'other',
                player: { displayName: 'A player', nbaTeam: 'LAL', position: 'PG' } },
        },
        budgetByMember: new Map([['me', { remaining: 200 }], ['other', { teamName: 'Other team' }]]),
        bidText: '2', timeLeft: 59, realtimeConnected: false, actionsReady: true,
    } as unknown as Controller
})
afterEach(async () => { await act(async () => screen?.unmount()) })

it('keeps bid controls mounted while the first live connection arrives', async () => {
    await act(async () => { screen = render(tree()) })
    const input = instanceOf('TextField')
    const first = screen.toJSON()
    expect(input.getAttribute('aria-label')).toBe('Bid amount')
    expect(input.props.readOnly).toBe(true)
    const button = findByLabel(screen.baseElement, 'Bid $2')
    expect((button as HTMLButtonElement).disabled).toBe(true)
    controller.realtimeConnected = true
    await act(async () => { screen.rerender(tree()) })
    expect(instanceOf('TextField')).toBe(input)
    expect(input.props.readOnly).toBe(false)
    expect((button as HTMLButtonElement).disabled).toBe(false)
    expect(JSON.stringify(first)).not.toContain('Bidding unlocks')
})

it('does not show a connection paragraph to the current leading bidder', async () => {
    controller.state!.openNomination!.currentBidderId = 'me'
    await act(async () => { screen = render(tree()) })
    expect(screen.baseElement.textContent).not.toContain('Bidding unlocks')
    expect(instancesOf('TextField')).toHaveLength(0)
})

it('keeps the clock and card boxes and only recolors them when the clock becomes urgent', async () => {
    controller.realtimeConnected = true
    controller.timeLeft = 11
    await act(async () => { screen = render(tree()) })
    const clock = () => textHosts(screen.baseElement)
        .find(node => node.textContent === formatCountdown(controller.timeLeft))!
    const classes = (node: HTMLElement) => String(node.className).split(' ')
    const card = () => elements(screen.baseElement).filter(node => node.tagName === 'DIV')[0]
    // AuctionLivePanel.module.css sizes .countdown and .countdownText; the urgent classes only change colors and the ring.
    expect(classes(clock())).toContain('countdownText')
    expect(classes(hostParent(clock())!)).toEqual(expect.arrayContaining(['countdown']))
    expect(classes(hostParent(clock())!)).not.toContain('countdownUrgent')
    expect(classes(card())).not.toContain('cardUrgent')
    controller.timeLeft = 10
    await act(async () => { screen.rerender(tree()) })
    expect(classes(hostParent(clock())!)).toEqual(expect.arrayContaining(['countdown', 'countdownUrgent']))
    expect(classes(clock())).toEqual(expect.arrayContaining(['countdownText', 'countdownTextUrgent']))
    expect(classes(card())).toEqual(expect.arrayContaining(['card', 'cardUrgent']))
})

it('shows team and roles, without age or experience, in the live draft player row', async () => {
    controller.state!.openNomination!.player!.age = 25
    controller.state!.openNomination!.player!.yearsExp = 3
    await act(async () => { screen = render(tree()) })
    const row = findByTestId(screen.baseElement, 'player-meta-line')
    const labels = textHosts(row).map(node => node.textContent)
    expect(labels).toEqual(['LAL · PG'])
})
