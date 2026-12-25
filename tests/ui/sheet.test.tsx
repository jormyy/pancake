// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Sheet } from '@/components/ui/Sheet'

const viewport = vi.hoisted(() => ({ width: 390 }))
vi.mock('@/lib/window-dimensions', () => ({ useWindowDimensions: () => ({ width: viewport.width, height: 844 }) }))
vi.mock('react-native', () => ({ Text: 'span', Platform: { OS: 'web' }, useWindowDimensions: () => ({ width: viewport.width, height: 844 }) }))
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }))

beforeEach(() => { viewport.width = 390 })
afterEach(cleanup)

it('renders a labelled modal dialog in a body portal on the first frame', () => {
    render(<div><Sheet visible title="Auto-set lineup" onClose={() => {}}>Choose dates</Sheet></div>)
    const dialog = screen.getByRole('dialog')
    expect(dialog.getAttribute('aria-modal')).toBe('true')
    expect(dialog.parentElement?.parentElement).toBe(document.body)
    const title = screen.getByText('Auto-set lineup')
    expect(dialog.getAttribute('aria-labelledby')).toBe(title.id)
    expect(screen.getByText('Choose dates')).toBeTruthy()
})

it('closes from the header button, the backdrop and Escape', () => {
    const onClose = vi.fn()
    render(<Sheet visible title="Menu" onClose={onClose}>Profile</Sheet>)
    const [backdrop, header] = screen.getAllByRole('button', { name: 'Close' })
    expect(header.className).toContain('close')
    fireEvent.click(header)
    fireEvent.click(backdrop)
    fireEvent.keyDown(document, { key: 'Escape' })
    fireEvent.keyDown(document, { key: 'Escape', repeat: true })
    expect(onClose).toHaveBeenCalledTimes(3)
})

it('keeps a titleless phone menu named and dismissible without a header row', () => {
    const onClose = vi.fn()
    render(<Sheet visible accessibilityLabel="Menu" onClose={onClose}>Profile</Sheet>)
    expect(screen.getByRole('dialog', { name: 'Menu' })).toBeTruthy()
    expect(screen.getAllByRole('button', { name: 'Close' })).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(onClose).toHaveBeenCalledOnce()
})

it('shows a header with a close control on wide screens even without a title', () => {
    viewport.width = 1440
    render(<Sheet visible accessibilityLabel="Menu" onClose={() => {}}>Profile</Sheet>)
    expect(screen.getAllByRole('button', { name: 'Close' })).toHaveLength(2)
    expect(document.querySelector('.panelCenter')).toBeTruthy()
})

it('moves focus inside while shown and returns it to the opener after closing', () => {
    function Harness({ open }: { open: boolean }) {
        return <><button type="button">Open menu</button><Sheet visible={open} title="Menu" onClose={() => {}}><button type="button">Profile</button></Sheet></>
    }
    const { rerender } = render(<Harness open={false} />)
    const opener = screen.getByRole('button', { name: 'Open menu' })
    opener.focus()
    rerender(<Harness open />)
    expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true)
    act(() => opener.focus())
    expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true)
    rerender(<Harness open={false} />)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(opener)
})

it('renders nothing while hidden or suspended', () => {
    const { rerender } = render(<Sheet visible={false} title="Menu" onClose={() => {}}>Profile</Sheet>)
    expect(screen.queryByRole('dialog')).toBeNull()
    rerender(<Sheet visible suspended title="Menu" onClose={() => {}}>Profile</Sheet>)
    expect(screen.queryByRole('dialog')).toBeNull()
})
