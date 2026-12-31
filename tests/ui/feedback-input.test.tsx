// @vitest-environment happy-dom
import { act, cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { IRResolutionModal } from '@/components/IRResolutionModal'
import { PressButton } from '@/components/Motion'
import { FeedbackProvider, feedbackBridge } from '@/components/ui/feedback'
import { rosterPlayer } from '../helpers/fixtures'

vi.mock('@/lib/supabase', () => ({ supabase: {} }))
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks() })

const button = (name: string) => screen.getByRole('button', { name })
const approve = () => button('Drop')
const origin = { clientX: 335, clientY: 782 }

// A tap on a newly mounted button can have click count 1 even in a double tap (WebKit).
function tap(target: HTMLElement, time: number, clientX = origin.clientX, pointerType = 'touch', clicked = { ...origin, clientX }) {
    vi.spyOn(performance, 'now').mockReturnValue(time)
    const point = { ...origin, clientX, pointerType }
    const down = createEvent.pointerDown(target, point)
    const up = createEvent.pointerUp(target, point)
    const click = createEvent.click(target, { ...clicked, pointerType, detail: 1 })
    for (const event of [down, up, click]) {
        Object.defineProperty(event, 'timeStamp', { value: time })
        fireEvent(target, event)
    }
}

// Regression: two taps on one Drop button dropped the player. Browsers click the button nearest a touch, so
// touching just outside its edge pressed at 335 but clicked at 321, and the same touch again looked like a new one.
it.each(['direct', 'activate'])('keeps the %s drop pending wherever a second touch lands in the first half second, then accepts one', async path => {
    const reserve = rosterPlayer({ id: 'ir', is_on_ir: true })
    const active = rosterPlayer({ id: 'active', players: { ...reserve.players, id: 'b', display_name: 'Player B' } })
    const drop = vi.fn().mockResolvedValue(undefined)
    render(<FeedbackProvider>
        <IRResolutionModal visible ineligibleIR={[reserve]} activeRoster={[active]} rosterSize={1}
            pendingPlayerName="Pickup" onActivate={vi.fn()} onCancel={vi.fn()} onDrop={drop} onDropAndActivate={drop} />
    </FeedbackProvider>)
    if (path === 'activate') fireEvent.click(button('Activate Player A'))
    const opener = button(path === 'direct' ? 'Drop Player A' : 'Drop Player B')
    tap(opener, 1000, 335, 'touch', { clientX: 321, clientY: 782 })
    const question = screen.getByRole('dialog', { name: path === 'direct' ? 'Drop Player A?' : 'Drop Player B to activate Player A?' })
    expect(question.textContent).toMatch(/waivers.*can’t undo/)
    for (const [time, x] of [[1150, 335], [1300, 348], [1499, 240]]) {
        await act(async () => { tap(approve(), time, x) })
        expect(drop).not.toHaveBeenCalled()
    }
    expect(question.isConnected && opener.isConnected).toBe(true)
    await act(async () => { tap(approve(), 1500, 335) })
    expect(drop).toHaveBeenCalledExactlyOnceWith(...(path === 'direct' ? [reserve] : [active, reserve]))
})

const prompt = { title: 'Drop Player A?', confirmText: 'Drop', destructive: true }

it('allows a later press in the same place and does not let a repeated approval answer the next question', async () => {
    const first = vi.fn(), second = vi.fn()
    const ask = () => {
        void feedbackBridge.api!.confirm(prompt).then(first)
        void feedbackBridge.api!.confirm({ ...prompt, title: 'Drop Player B?' }).then(second)
    }
    render(<FeedbackProvider><button onClick={ask}>Choose</button></FeedbackProvider>)
    tap(button('Choose'), 1000)
    await act(async () => { tap(approve(), 1600) })
    expect(first).toHaveBeenCalledExactlyOnceWith(true)
    await act(async () => { tap(approve(), 1700, 338) })
    expect(second).not.toHaveBeenCalled()
    expect(screen.getByText('Drop Player B?')).toBeTruthy()
    await act(async () => { fireEvent.click(approve(), { detail: 0 }) })
    expect(second).toHaveBeenCalledExactlyOnceWith(true)
})

it.each(['mouse', 'pen'])('ignores a repeated %s approval without delaying cancellation or Escape', async pointerType => {
    const result = vi.fn()
    const ask = (destructive: boolean) => { void feedbackBridge.api!.confirm({ ...prompt, destructive }).then(result) }
    render(<FeedbackProvider>
        <button onClick={() => ask(true)}>Choose</button>
        <button onClick={() => ask(false)}>Continue</button>
    </FeedbackProvider>)
    const opener = button('Choose')
    opener.focus()
    tap(opener, 1000, 335, pointerType)
    await act(async () => { tap(approve(), 1100, 335, pointerType) })
    expect(result).not.toHaveBeenCalled()
    await act(async () => { tap(button('Cancel'), 1200, 140, pointerType) })
    expect(document.activeElement).toBe(opener)
    tap(opener, 1300, 335, pointerType)
    await act(async () => { fireEvent.keyDown(document, { key: 'Escape' }) })
    expect(document.activeElement).toBe(opener)
    tap(button('Continue'), 1400, 335, pointerType)
    await act(async () => { tap(approve(), 1500, 335, pointerType) })
    tap(opener, 1600, 335, pointerType)
    await act(async () => { tap(approve(), 1700, 285, pointerType) })
    expect(result.mock.calls).toEqual([[false], [false], [true], [true]])
})

it('does not take the release of the long press that opened the question as approval', async () => {
    vi.useFakeTimers()
    const result = vi.fn()
    const ask = () => { void feedbackBridge.api!.confirm(prompt).then(result) }
    render(<FeedbackProvider><PressButton onLongPress={ask} delayLongPress={400}>Player A</PressButton></FeedbackProvider>)
    const row = button('Player A')
    fireEvent.pointerDown(row, { ...origin, pointerType: 'touch' })
    act(() => { vi.advanceTimersByTime(400) })
    expect(screen.getByText(prompt.title)).toBeTruthy()
    act(() => { vi.advanceTimersByTime(1000) })
    fireEvent.pointerUp(row, { ...origin, pointerType: 'touch' })
    const release = createEvent.click(approve(), { ...origin, detail: 1 })
    Object.defineProperty(release, 'timeStamp', { value: 1400 })
    await act(async () => { fireEvent(approve(), release) })
    expect(result).not.toHaveBeenCalled()
    await act(async () => { tap(approve(), 1500) })
    expect(result).toHaveBeenCalledExactlyOnceWith(true)
})
