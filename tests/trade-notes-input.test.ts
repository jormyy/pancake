// @vitest-environment happy-dom
import React from 'react'
import { act, render, fireEvent, type RenderResult } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { MultiTeamTradeBuilder } from '@/components/trades/MultiTeamTradeBuilder'
import { validateTradeNotes } from '@/lib/trade-composer'
import { MAX_TRADE_NOTES_BYTES } from '@pancake/core'
import type { TradeParticipantView } from '@/lib/trade-ui-model'
import { fieldOf, findByTestId } from './helpers/dom-tree'
vi.mock('@/hooks/use-league-timezone', () => ({ useLeagueTimezone: () => 'America/Los_Angeles' }))

vi.mock('@/lib/window-dimensions', () => ({ useWindowDimensions: () => ({ width: 1_024, height: 768 }) }))
vi.mock('@/components/ui/MaterialIcons', () => ({ default: 'MaterialIcons' }))
vi.mock('@/components/trades/MultiTeamTradeOverview', () => ({ MultiTeamTradeOverview: 'MultiTeamTradeOverview' }))
vi.mock('@/components/trades/ParticipantTradePanel', () => ({ ParticipantTradePanel: 'ParticipantTradePanel' }))


const participant = (memberId: string, destinationId: string): TradeParticipantView => ({
    memberId,
    destinationIds: [destinationId],
    defaultDestinationId: destinationId,
    roster: [],
    picks: [],
    selectedPlayerIds: new Set(),
    selectedPickIds: new Set(),
    playerDestinationIds: {},
    pickDestinationIds: {},
    faabInputs: {},
})

const renderBuilder = async (notes: string) => {
    let renderer!: RenderResult
    const onNotesChange = vi.fn()
    await act(async () => {
        renderer = render(React.createElement(MultiTeamTradeBuilder, {
            participants: [participant('me', 'them'), participant('them', 'me')],
            items: [],
            myMemberId: 'me',
            faabEnabled: true,
            notes,
            notesError: validateTradeNotes(notes).error,
            expirationDays: '3',
            expirationError: null,
            rosterError: null,
            rosterLoading: false,
            avgMap: new Map(),
            avgStatsMap: new Map(),
            participantName: (memberId: string) => memberId,
            onRetry: vi.fn(),
            onTogglePlayer: vi.fn(),
            onTogglePick: vi.fn(),
            onRemoveAsset: vi.fn(),
            onPlayerDestinationChange: vi.fn(),
            onPickDestinationChange: vi.fn(),
            onFaabChange: vi.fn(),
            onNotesChange,
            onExpirationDaysChange: vi.fn(),
        }))
    })
    return { renderer, onNotesChange }
}

describe('trade notes input', () => {
    it('accepts and counts the 2,000-byte boundary', async () => {
        const { renderer, onNotesChange } = await renderBuilder('é'.repeat(1_000))
        const input = fieldOf(renderer.baseElement, 'trade-notes-input')
        const count = findByTestId(renderer.baseElement, 'trade-notes-count')

        expect(input.getAttribute('maxlength')).toBeNull()
        expect(input.getAttribute('aria-invalid')).toBe('false')
        expect(count.textContent).toBe(`${MAX_TRADE_NOTES_BYTES} / ${MAX_TRADE_NOTES_BYTES} bytes`)
        await act(async () => { fireEvent.change(input, { target: { value: 'é'.repeat(1_001) } }) })
        expect(onNotesChange).not.toHaveBeenCalled()
        await act(async () => { renderer.unmount() })
    })

    it('announces and counts an oversized edit or counter prefill', async () => {
        const { renderer, onNotesChange } = await renderBuilder('😀'.repeat(501))
        const input = fieldOf(renderer.baseElement, 'trade-notes-input')
        const count = findByTestId(renderer.baseElement, 'trade-notes-count')
        const error = findByTestId(renderer.baseElement, 'trade-notes-error')

        expect(input.getAttribute('aria-invalid')).toBe('true')
        expect(input.getAttribute('aria-label')).toContain('Notes must contain at most 2000 UTF-8 bytes.')
        expect(count.textContent).toBe(`2004 / ${MAX_TRADE_NOTES_BYTES} bytes`)
        expect(error.getAttribute('role')).toBe('alert')
        await act(async () => { fireEvent.change(input, { target: { value: '😀'.repeat(500) } }) })
        expect(onNotesChange).toHaveBeenCalledWith('😀'.repeat(500))
        await act(async () => { renderer.unmount() })
    })
})

vi.mock('@/lib/shared/api', () => ({ API_URL: 'http://127.0.0.1:54321/functions/v1/api' }))
