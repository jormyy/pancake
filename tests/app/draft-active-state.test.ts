// @vitest-environment happy-dom
import React from 'react'
import { act, render, type RenderResult } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { ActiveDraftEntry } from '@/components/league/DraftActiveState'
import type { Draft } from '@/lib/draft'
import { labelOf, pressables, textHosts } from '@/tests/helpers/dom-tree'

vi.mock('@/lib/window-dimensions', () => ({ useWindowDimensions: () => ({ width: 393, height: 852 }) }))

const draft = (status: string): Draft => ({
    id: 'draft', leagueId: 'league', status, draftType: 'snake', isMock: false, currentNominationOrder: 0, nominationOrderMode: 'user_nominated',
    budgetPerTeam: null, scheduledAt: null, roomName: null, createdByMemberId: null, pickTimerSeconds: 60, timerExpiryBehavior: 'auto_pick',
    rounds: 3, startedAt: null, pauseReason: null, pausedAt: null, pausedRemainingSeconds: null,
})

it.each([
    ['pending', 'drafting', 'Upcoming Draft', 'Join Rookie Draft'],
    ['in_progress', 'drafting', 'Live Draft', 'Join Rookie Draft'],
    ['paused', 'drafting', 'Live Draft', 'Resume Rookie Draft'],
    ['completed', 'drafting', 'Draft Results', 'Resolve Rookie Draft'],
    ['completed', 'active', 'Draft Results', 'View Rookie Draft Results'],
    ['cancelled', 'drafting', 'Draft Stopped', 'View Rookie Draft Results'],
    ['cancelled', 'active', 'Draft Stopped', 'View Rookie Draft Results'],
] as const)('names a %s rookie draft in a %s league', async (status, leagueStatus, title, action) => {
    let card!: RenderResult
    await act(async () => {
        card = render(React.createElement(ActiveDraftEntry, {
            activeDraft: draft(status), activeDraftLoading: false, leagueStatus, isCommissioner: false, draftLoading: false, draftChanging: false,
            onJoinDraft: vi.fn(), onReseedRookiePicks: vi.fn(),
        }))
    })
    try {
        const texts = textHosts(card.baseElement).map((node) => node.textContent)
        expect(texts[0]).toBe(title)
        expect(pressables(card.baseElement).map(labelOf)).toEqual([action])
    } finally { await act(async () => card.unmount()) }
})
