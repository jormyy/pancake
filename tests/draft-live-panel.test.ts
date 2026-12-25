import React from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AuctionLivePanel } from '@/components/league/draft-room/AuctionLivePanel'
import { formatCountdown } from '@/lib/format'
import { TextField } from '@/components/ui/TextField'
import { findByLabel, findByTestId, hostParent, textHosts } from './helpers/host-tree'
vi.mock('@/hooks/use-league-timezone', () => ({ useLeagueTimezone: () => 'America/Los_Angeles' }))

vi.mock('react-native', () => ({ Image: 'Image',
    Platform: { OS: 'web' }, View: 'View', Text: 'Text', TextInput: 'TextInput',
    StyleSheet: { create: (value: unknown) => value },
}))
vi.mock('@/components/Avatar', () => ({ Avatar: 'Avatar' }))
vi.mock('@/components/TaxiAcquisitionChoice', () => ({ TaxiAcquisitionChoice: 'TaxiAcquisitionChoice' }))
vi.mock('@/components/Motion', () => ({ MotionPressable: 'MotionPressable' }))
vi.mock('@/lib/shared/api', () => ({ API_URL: 'http://127.0.0.1:57121/functions/v1/api' }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

type Controller = React.ComponentProps<typeof AuctionLivePanel>['controller']
let screen: ReactTestRenderer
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
    await act(async () => { screen = create(tree()) })
    const input = screen.root.findByType(TextField)
    const first = screen.toJSON()
    expect(input.props.accessibilityLabel).toBe('Bid amount')
    expect(input.props.editable).toBe(false)
    const button = findByLabel(screen.root, 'Bid $2')
    expect(button.props.disabled).toBe(true)
    controller.realtimeConnected = true
    await act(async () => { screen.update(tree()) })
    expect(screen.root.findByType(TextField)).toBe(input)
    expect(input.props.editable).toBe(true)
    expect(button.props.disabled).toBe(false)
    expect(JSON.stringify(first)).not.toContain('Bidding unlocks')
})

it('does not show a connection paragraph to the current leading bidder', async () => {
    controller.state!.openNomination!.currentBidderId = 'me'
    await act(async () => { screen = create(tree()) })
    expect(JSON.stringify(screen.toJSON())).not.toContain('Bidding unlocks')
    expect(screen.root.findAllByType(TextField)).toHaveLength(0)
})

it('keeps the clock and card boxes and only recolors them when the clock becomes urgent', async () => {
    controller.realtimeConnected = true
    controller.timeLeft = 11
    await act(async () => { screen = create(tree()) })
    const clock = () => textHosts(screen.root)
        .find(node => node.props.children === formatCountdown(controller.timeLeft))!
    const classes = (node: ReactTestInstance) => String(node.props.className).split(' ')
    const card = () => screen.root.findAll(node => node.type === 'div')[0]
    // AuctionLivePanel.module.css sizes .countdown and .countdownText; the urgent classes only change colors and the ring.
    expect(classes(clock())).toContain('countdownText')
    expect(classes(hostParent(clock())!)).toEqual(expect.arrayContaining(['countdown']))
    expect(classes(hostParent(clock())!)).not.toContain('countdownUrgent')
    expect(classes(card())).not.toContain('cardUrgent')
    controller.timeLeft = 10
    await act(async () => { screen.update(tree()) })
    expect(classes(hostParent(clock())!)).toEqual(expect.arrayContaining(['countdown', 'countdownUrgent']))
    expect(classes(clock())).toEqual(expect.arrayContaining(['countdownText', 'countdownTextUrgent']))
    expect(classes(card())).toEqual(expect.arrayContaining(['card', 'cardUrgent']))
})

it('shows team and roles, without age or experience, in the live draft player row', async () => {
    controller.state!.openNomination!.player!.age = 25
    controller.state!.openNomination!.player!.yearsExp = 3
    await act(async () => { screen = create(tree()) })
    const row = findByTestId(screen.root, 'player-meta-line')
    const labels = textHosts(row).map(node => node.props.children)
    expect(labels).toEqual(['LAL · PG'])
})
