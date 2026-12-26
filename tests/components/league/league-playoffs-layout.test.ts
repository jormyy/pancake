// @vitest-environment happy-dom
import React from 'react'
import { act, render, type RenderResult } from '@testing-library/react'
import { findAllByText, findByLabel, textHosts } from '@/tests/helpers/dom-tree'
import { findAllMocks } from '@/tests/helpers/mock-host'
import { expect, it, vi } from 'vitest'
import { LeaguePlayoffs } from '@/components/league/LeaguePlayoffs'
import type { StandingRow } from '@/lib/scoring'

const state = vi.hoisted(() => ({ getBracket: vi.fn() }))

vi.mock('@/lib/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('@/components/league/draft-room/useDraftActivity', () => {
    const gate = { canRead: () => true, capture: () => 0, isCurrent: () => true }
    return { useDraftActivity: () => ({ ...gate, epoch: 0 }) }
})
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({ current: { id: 'member' }, currentLeague: { id: 'league' } }) }))
vi.mock('@/lib/bracket', () => ({ getPlayoffBracket: state.getBracket }))
vi.mock('@/components/Motion', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ PressButton: mockHost('PressButton') }) })
vi.mock('@/components/ui/Badge', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Badge: mockHost('Badge') }) })
vi.mock('@/components/ui', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ ErrorBanner: mockHost('ErrorBanner'), LoadingState: mockHost('LoadingState'), usePageMetrics: () => ({ padX: 16 }) }) })
vi.mock('@/components/EmptyState', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ EmptyState: mockHost('EmptyState'), StatusEmptyState: mockHost('StatusEmptyState') }) })
vi.mock('@/lib/format', () => ({ formatPoints: (value: number) => String(value) }))
vi.mock('@/lib/persistent-cache', () => ({ readPersistentCache: () => undefined, writePersistentCache: () => {} }))


const matchup = (id: string, homeName: string, awayName: string, week: number, endWeek: number | undefined, homePoints: number | null, awayPoints: number | null, isFinalized = false) => ({
    id, round: 'semifinal', weekNumber: week, endWeekNumber: endWeek,
    homeId: 'member', homeName, homePoints, awayId: 'other', awayName, awayPoints, winnerId: null, isFinalized,
})

const texts = (screen: RenderResult) => textHosts(screen.baseElement).map(node => (node.children as unknown[]).join(''))

it('shows each round once and one single-line row per matchup', async () => {
    state.getBracket.mockResolvedValue({
        quarterfinals: [], champion: null, final: null,
        rounds: [
            { number: 1, label: 'Semifinals', matchups: [matchup('s1', 'Owls', 'Foxes', 20, 21, 112.4, 98.2)] },
            { number: 2, label: 'Championship', matchups: [matchup('f1', 'Hawks', 'Jays', 22, undefined, null, null)] },
        ],
    })
    let screen!: RenderResult
    await act(async () => { screen = render(React.createElement(LeaguePlayoffs, { standings: [], playoffEntrants: 4 })) })
    try {
        expect(findAllByText(screen.baseElement, 'Semifinals · Weeks 20–21')).toHaveLength(1)
        expect(findAllByText(screen.baseElement, 'Weeks 20–21')).toHaveLength(0)
        expect(findAllByText(screen.baseElement, 'Championship · Week 22')).toHaveLength(1)
        expect(findAllMocks(screen.baseElement, 'Badge').map(node => node.props.label)).toEqual(['Live', 'Upcoming'])
        expect(findByLabel(screen.baseElement, 'Open Owls versus Foxes')).toBeTruthy()
        expect(findByLabel(screen.baseElement, 'Open Hawks versus Jays')).toBeTruthy()
        const all = texts(screen)
        expect(all).toContain('112.4 – 98.2')
        expect(all.filter(text => text.includes('Weeks 20–21'))).toHaveLength(1)
        expect(all).not.toContain('—')
    } finally {
        await act(async () => screen.unmount())
    }
})

it('names projected rounds once without matchup week headers or actions', async () => {
    state.getBracket.mockResolvedValue(null)
    const standings: StandingRow[] = Array.from({ length: 4 }, (_, index) => ({ memberId: `team-${index}`, teamName: `Team ${index}`, wins: 4 - index, losses: index, ties: 0, pointsFor: 100, maxPointsFor: 200, pointsAgainst: 100 }))
    let screen!: RenderResult
    await act(async () => { screen = render(React.createElement(LeaguePlayoffs, { standings, playoffEntrants: 4 })) })
    try {
        const all = texts(screen)
        expect(all.filter(text => text === 'Semifinals')).toHaveLength(1)
        expect(all.filter(text => text === 'Championship')).toHaveLength(1)
        expect(all).toContain('Projected bracket — based on current standings')
        expect(findAllMocks(screen.baseElement, 'PressButton')).toHaveLength(0)
        expect(all).not.toContain('—')
    } finally {
        await act(async () => screen.unmount())
    }
})
