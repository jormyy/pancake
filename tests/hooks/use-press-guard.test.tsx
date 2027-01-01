// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { usePressGuard } from '@/hooks/use-press-guard'

type Controls = { label?: string; off?: boolean; neighbor?: boolean }
const picked = vi.fn()
let top: number

function Screen({ label = 'Pick A', off, neighbor = true }: Controls) {
    return <>
        <button>Retry</button>
        <div data-testid="around" {...usePressGuard()}>
            <button id="pick" disabled={off} onClick={picked}>{label}</button>
            {neighbor ? <button>List</button> : null}
        </div>
    </>
}
beforeEach(() => {
    picked.mockReset()
    top = 100
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
        if (this.id === 'pick') return new DOMRect(0, top, 100, 40)
        return this.textContent === 'List' && this.isConnected ? new DOMRect(110, 100, 100, 40) : new DOMRect()
    })
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

type Where = 'on it' | 'just below it' | 'well below it' | 'on Retry'
/** A finger presses, the screen can change while it is held, and the browser clicks Pick. */
function tap(where: Where, { before, held, size = 20, detail = 1 }: { before?: Controls; held?: () => Controls | undefined; size?: number; detail?: number } = {}) {
    const { rerender } = render(<Screen {...before} />)
    const pick = document.getElementById('pick')!
    const target = where === 'on it' ? pick : where === 'on Retry' ? screen.getByText('Retry') : screen.getByTestId('around')
    const finger = { pointerId: 2, width: size, height: size, clientX: 90, clientY: where === 'on it' ? 120 : where === 'just below it' ? 143 : 190 }
    fireEvent.pointerDown(target, finger)
    const change = held?.()
    if (change) rerender(<Screen {...change} />)
    fireEvent.pointerUp(target, finger)
    fireEvent.click(pick, { pointerId: 1, detail })
}

it.each<[string, Where, Parameters<typeof tap>[1]?]>([
    ['on the button, clicked under another pointer id', 'on it'],
    ['on the button, which moves while held', 'on it', { held: () => { top = 160; return undefined } }],
    ['just outside the button', 'just below it'],
    ['from a screen reader, sent with the wrong target', 'on Retry', { size: 0 }],
    ['from the keyboard', 'on Retry', { detail: 0 }],
])('takes a press %s', (_press, where, how) => {
    tap(where, how)
    expect(picked).toHaveBeenCalledOnce()
})

it.each<[string, Where, Parameters<typeof tap>[1]?]>([
    ['began on another control', 'on Retry'],
    ['began well away from it', 'well below it'],
    ['began while it was off', 'on it', { before: { off: true }, held: () => ({}) }],
    ['began beside it while it was off', 'just below it', { before: { off: true }, held: () => ({}) }],
    ['was held while its meaning changed', 'on it', { held: () => ({ label: 'Pick B' }) }],
    ['was held beside it while it moved there', 'just below it', { held: () => { top = 102; return undefined } }],
    ['was held beside it while the control next to it went away', 'just below it', { held: () => ({ neighbor: false }) }],
])('stops a press that %s', (_press, where, how) => {
    tap(where, how)
    expect(picked).not.toHaveBeenCalled()
})

it.each(['was taken away by the system', 'never began here'])('stops a click whose press %s', how => {
    render(<Screen />)
    const pick = document.getElementById('pick')!
    if (how.includes('system')) {
        fireEvent.pointerDown(pick, { pointerId: 2, width: 20, height: 20 })
        fireEvent.pointerCancel(pick, { pointerId: 2 })
    }
    fireEvent.click(pick, { detail: 1 })
    expect(picked).not.toHaveBeenCalled()
})
