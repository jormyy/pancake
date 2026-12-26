// @vitest-environment happy-dom
import './helpers/native-component-mocks'
import React from 'react'
import { act, render, fireEvent, type RenderResult } from '@testing-library/react'
import { findAllByLabel, findByLabel, press, textHosts } from '@/tests/helpers/dom-tree'
import { expect, it, vi } from 'vitest'
import { TradeBlockNoteButton, TradeBlockNoteEditor } from '@/components/trades/TradeBlockNoteEditor'
import { isPwaUpdateHeld } from '@/lib/pwa-update-guard'
import type { TradeBlockItem } from '@/lib/trades'
import { storedDraftYear } from '@/lib/picks'

vi.mock('@/components/ui/Button', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Button: mockHost('Button') }) })

const item: TradeBlockItem = { id: 'listing', memberId: 'member', teamName: 'Team', updatedAt: '', note: null,
    asset: { kind: 'pick', pickId: 'pick', seasonYear: storedDraftYear(2028), round: 1, originalTeamName: 'Team' } }

function NoteHarness({ onSave }: { onSave: (item: TradeBlockItem, note: string) => Promise<boolean | undefined> }) {
    const [open, setOpen] = React.useState(false)
    return open
        ? React.createElement(TradeBlockNoteEditor, { item, label: '2028 pick', disabled: false, onSave, onClose: () => setOpen(false) })
        : React.createElement(TradeBlockNoteButton, { label: '2028 pick', disabled: false, onClick: () => setOpen(true) })
}

it('labels the note action on the row itself', async () => {
    let renderer!: RenderResult
    await act(async () => { renderer = render(React.createElement(TradeBlockNoteButton, { label: '2028 pick', disabled: false, onClick: () => {} })) })
    const labels = textHosts(renderer.baseElement).map(node => node.textContent)
    expect(labels).toContain('Note')
    expect(findAllByLabel(renderer.baseElement, 'Edit trade block note for 2028 pick')).toHaveLength(1)
    await act(async () => renderer.unmount())
})

it('retains a failed note edit and closes only after a successful save', async () => {
    vi.stubGlobal('window', new EventTarget())
    const onSave = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    let renderer!: RenderResult
    await act(async () => { renderer = render(React.createElement(NoteHarness, { onSave })) })
    await act(async () => press(findByLabel(renderer.baseElement, 'Edit trade block note for 2028 pick')))
    await act(async () => fireEvent.change(renderer.baseElement.querySelector<HTMLElement>('[aria-label="Trade block note for 2028 pick"]')!, { target: { value: 'Young guards' } }))
    expect(isPwaUpdateHeld()).toBe(true)
    await act(async () => { await fireEvent.click(renderer.baseElement.querySelector<HTMLElement>('[title="Save note"]')!) })
    expect(onSave).toHaveBeenLastCalledWith(item, 'Young guards')
    expect((renderer.baseElement.querySelector<HTMLElement>('[aria-label="Trade block note for 2028 pick"]')! as HTMLInputElement).value).toBe('Young guards')
    await act(async () => { await fireEvent.click(renderer.baseElement.querySelector<HTMLElement>('[title="Save note"]')!) })
    expect([...renderer.baseElement.querySelectorAll<HTMLElement>('[aria-label="Trade block note for 2028 pick"]')]).toHaveLength(0)
    expect(isPwaUpdateHeld()).toBe(false)
    expect(findAllByLabel(renderer.baseElement, 'Edit trade block note for 2028 pick')).toHaveLength(1)
    await act(async () => renderer.unmount())
    vi.unstubAllGlobals()
})
