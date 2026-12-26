// @vitest-environment happy-dom
import React from 'react'
import { act, render, fireEvent, type RenderResult } from '@testing-library/react'
import { elements, fieldOf, findByTestId, press } from '@/tests/helpers/dom-tree'
import { findMock, findAllMocks } from '@/tests/helpers/mock-host'
import { describe, expect, it, vi } from 'vitest'
import { ParticipantTradePanel } from '@/components/trades/ParticipantTradePanel'
import { MAX_TRADE_FAAB_DIGITS } from '@/lib/multi-team-trade-state'
import { MAX_TRADE_FAAB_AMOUNT } from '@pancake/core'
import type { TradeParticipantView } from '@/lib/trade-ui-model'

const navigation = vi.hoisted(() => ({ focused: true }))
vi.mock('@/lib/navigation', () => ({ useRouter: () => ({ push: vi.fn() }), useIsFocused: () => navigation.focused }))
vi.mock('@/components/trades/TradeAssetColumn', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ TradeAssetColumn: mockHost('TradeAssetColumn') }) })
vi.mock('@/components/ui/Sheet', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Sheet: mockHost('Sheet') }) })
vi.mock('@/components/ui/MaterialIcons', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ default: mockHost('MaterialIcons') }) })


const renderPanel = async (value: string, onFaabChange = vi.fn(), selectedPlayerIds = new Set<string>(), onTogglePlayer = vi.fn(), onTogglePick = vi.fn()) => {
    const participant: TradeParticipantView = {
        memberId: 'me',
        destinationIds: ['them'],
        defaultDestinationId: 'them',
        roster: [],
        picks: [],
        selectedPlayerIds,
        selectedPickIds: new Set(),
        playerDestinationIds: {},
        pickDestinationIds: {},
        faabInputs: { them: value },
    }
    let renderer!: RenderResult
    const element = () => React.createElement(ParticipantTradePanel, {
        participant,
        myMemberId: 'me',
        faabEnabled: true,
        avgMap: new Map(),
        avgStatsMap: new Map(),
        participantName: (memberId: string) => memberId,
        onTogglePlayer,
        onTogglePick,
        blockedPlayerIds: new Set<string>(),
        blockedPickIds: new Set<string>(),
        onPlayerDestinationChange: vi.fn(),
        onPickDestinationChange: vi.fn(),
        onFaabChange,
    })
    await act(async () => { renderer = render(element()) })
    const rerender = () => act(async () => { renderer.rerender(element()) })
    return { renderer, onFaabChange, rerender }
}

const openAddSheet = async (renderer: RenderResult) => {
    await act(async () => { await press(findByTestId(renderer.baseElement, 'trade-add-assets-me')) })
}

const proposalText = (renderer: RenderResult) => elements(renderer.baseElement).filter((node) => node.tagName === 'SPAN')
    .map((node) => node.textContent ?? '')

function fabricReplacement(
    maxLength: number,
    currentValue: string,
    replacedLength: number,
    replacement: string,
): string | null {
    const allowedLength = maxLength - currentValue.length + replacedLength
    if (allowedLength <= 0) return null
    return allowedLength > replacement.length ? replacement : replacement.slice(0, allowedLength)
}

describe('trade FAAB input', () => {
    it('shows only the add action on an empty side and keeps zero FAAB out of the proposal', async () => {
        for (const value of ['', '0']) {
            const { renderer } = await renderPanel(value)
            expect(elements(renderer.baseElement).filter((node) => (node.type as unknown) === 'input')).toHaveLength(0)
            expect(proposalText(renderer)).toEqual(['You send', 'Add players, picks or FAAB'])
            await openAddSheet(renderer)
            expect(proposalText(renderer).slice(-2)).toEqual(['FAAB', 'To them'])
            expect((fieldOf(renderer.baseElement, 'trade-faab-me-them') as HTMLInputElement).value).toBe(value)
            await act(async () => { renderer.unmount() })
        }
    })

    it('lists positive FAAB in the proposal, edits it in Add and removes it back to empty', async () => {
        const { renderer, onFaabChange } = await renderPanel('25')
        expect(proposalText(renderer)).toEqual(['You send', '$', '$25 FAAB', 'to them', 'Remove', 'Add players, picks or FAAB'])
        await act(async () => { await press(findByTestId(renderer.baseElement, 'trade-faab-edit-me-them')) })
        const input = fieldOf(renderer.baseElement, 'trade-faab-me-them')
        expect((input as HTMLInputElement).value).toBe('25')
        await act(async () => { fireEvent.change(input, { target: { value: '40' } }) })
        expect(onFaabChange).toHaveBeenLastCalledWith('me', 'them', '40')
        await act(async () => { await press(findByTestId(renderer.baseElement, 'trade-remove-me-faab-them')) })
        expect(onFaabChange).toHaveBeenLastCalledWith('me', 'them', '')
        await act(async () => { renderer.unmount() })
    })

    it('accepts 1,000,000 and prevents increasing to 1,000,001', async () => {
        const { renderer, onFaabChange } = await renderPanel(String(MAX_TRADE_FAAB_AMOUNT))
        await openAddSheet(renderer)
        const input = fieldOf(renderer.baseElement, 'trade-faab-me-them')

        expect(input.getAttribute('aria-invalid')).toBe('false')
        expect((input as HTMLInputElement).maxLength).toBe(MAX_TRADE_FAAB_DIGITS)
        await act(async () => { fireEvent.change(input, { target: { value: String(MAX_TRADE_FAAB_AMOUNT + 1) } }) })
        expect(onFaabChange).not.toHaveBeenCalled()
        await act(async () => { fireEvent.change(input, { target: { value: '9'.repeat(100_000) } }) })
        expect(onFaabChange).not.toHaveBeenCalled()
        await act(async () => { renderer.unmount() })
    })

    it('announces a historical oversized prefill and allows monotonic recovery', async () => {
        const historicalPrefill = '2147483647'
        const { renderer, onFaabChange } = await renderPanel(historicalPrefill)
        await openAddSheet(renderer)
        const input = fieldOf(renderer.baseElement, 'trade-faab-me-them')
        const error = findByTestId(renderer.baseElement, 'trade-faab-error-me-them')

        expect(input.getAttribute('aria-invalid')).toBe('true')
        expect((input as HTMLInputElement).maxLength).toBe(historicalPrefill.length)
        expect(input.getAttribute('aria-label')).toContain('FAAB amount cannot exceed 1,000,000.')
        expect(error.getAttribute('role')).toBe('alert')
        expect(fabricReplacement((input as HTMLInputElement).maxLength, historicalPrefill, 1, '')).toBe('')
        await act(async () => { fireEvent.change(input, { target: { value: '214748364' } }) })
        expect(onFaabChange).toHaveBeenCalledWith('me', 'them', '214748364')
        onFaabChange.mockClear()
        await act(async () => { fireEvent.change(input, { target: { value: '3147483647' } }) })
        await act(async () => { fireEvent.change(input, { target: { value: '9'.repeat(100_000) } }) })
        expect(onFaabChange).not.toHaveBeenCalled()
        await act(async () => { fireEvent.change(input, { target: { value: String(MAX_TRADE_FAAB_AMOUNT) } }) })
        expect(onFaabChange).toHaveBeenCalledWith('me', 'them', String(MAX_TRADE_FAAB_AMOUNT))
        await act(async () => { renderer.unmount() })
    })

    it('keeps the native paste cap at the canonical digit count for normal values', async () => {
        const { renderer } = await renderPanel('')
        await openAddSheet(renderer)
        const input = fieldOf(renderer.baseElement, 'trade-faab-me-them')

        expect((input as HTMLInputElement).maxLength).toBe(MAX_TRADE_FAAB_DIGITS)
        expect(fabricReplacement((input as HTMLInputElement).maxLength, '', 0, '99999999')).toBe('9999999')
        await act(async () => { renderer.unmount() })
    })
})

describe('trade asset picker', () => {
    const sheet = (renderer: RenderResult) => findAllMocks(renderer.baseElement, 'Sheet')[0]
    const column = (renderer: RenderResult) => findMock(renderer.baseElement, 'TradeAssetColumn')

    it('keeps the picker open while adding multiple players, removing a player, or choosing a pick until closed', async () => {
        const onTogglePlayer = vi.fn()
        const onTogglePick = vi.fn()
        const { renderer } = await renderPanel('', vi.fn(), new Set(['kept']), onTogglePlayer, onTogglePick)
        await openAddSheet(renderer)
        await act(async () => { column(renderer).props.onTogglePlayer('kept') })
        await act(async () => { column(renderer).props.onTogglePick('pick-1') })
        expect(sheet(renderer).props.visible).toBe(true)
        await act(async () => {
            column(renderer).props.onTogglePlayer('first')
            column(renderer).props.onTogglePlayer('second')
        })
        expect(sheet(renderer).props.visible).toBe(true)
        expect(onTogglePlayer.mock.calls).toEqual([['me', 'kept'], ['me', 'first'], ['me', 'second']])
        expect(onTogglePick.mock.calls).toEqual([['me', 'pick-1']])
        await act(async () => { sheet(renderer).props.onClose() })
        expect(sheet(renderer).props.visible).toBe(false)
        await act(async () => { renderer.unmount() })
    })

    it('suspends the open picker while a player profile covers the trade and resumes it on return', async () => {
        const { renderer, rerender } = await renderPanel('')
        await openAddSheet(renderer)
        navigation.focused = false
        await rerender()
        expect(sheet(renderer).props).toMatchObject({ visible: true, suspended: true })
        navigation.focused = true
        await rerender()
        expect(sheet(renderer).props).toMatchObject({ visible: true, suspended: false })
        await act(async () => { renderer.unmount() })
    })
})

vi.mock('@/lib/shared/api', () => ({ API_URL: 'http://127.0.0.1:54321/functions/v1/api' }))
