// @vitest-environment happy-dom
import { act, cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { IRResolutionModal } from '@/components/IRResolutionModal'
import { PressButton } from '@/components/Motion'
import { FeedbackProvider, feedbackBridge } from '@/components/ui/feedback'
import { rosterPlayer } from '../helpers/fixtures'

vi.mock('@/lib/supabase', () => ({ supabase: {} }))

// A page that stalls draws nothing while the clock runs on, so time and frames move separately here.
let now: number
let frames: Map<number, FrameRequestCallback>
const stall = (ms: number) => { now += ms }
const drawUntil = (time: number, frameMs = 16) => {
    while (now < time) {
        now = Math.min(now + frameMs, time)
        const due = [...frames.values()]
        frames.clear()
        act(() => { for (const frame of due) frame(now) })
    }
}
beforeEach(() => {
    let id = 0
    now = 1000
    frames = new Map()
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    vi.stubGlobal('requestAnimationFrame', (frame: FrameRequestCallback) => { frames.set(++id, frame); return id })
    vi.stubGlobal('cancelAnimationFrame', (frame: number) => { frames.delete(frame) })
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

const button = (name: string) => screen.getByRole('button', { name })
const approve = () => button('Drop')
const origin = { clientX: 335, clientY: 782 }

// A tap on a newly mounted button can have click count 1 even in a double tap (WebKit).
function tap(target: HTMLElement, clientX = origin.clientX, pointerType = 'touch', clicked = { ...origin, clientX }, time = now, pressed = target) {
    const point = { ...origin, clientX, pointerType }
    const down = createEvent.pointerDown(pressed, point)
    const up = createEvent.pointerUp(pressed, point)
    const click = createEvent.click(target, { ...clicked, pointerType, detail: 1 })
    for (const event of [down, up, click]) {
        Object.defineProperty(event, 'timeStamp', { value: time })
        fireEvent(event === click ? target : pressed, event)
    }
}

const chooseDrop = (path: string) => {
    const reserve = rosterPlayer({ id: 'ir', is_on_ir: true })
    const active = rosterPlayer({ id: 'active', players: { ...reserve.players, id: 'b', display_name: 'Player B' } })
    const drop = vi.fn().mockResolvedValue(undefined)
    render(<FeedbackProvider>
        <IRResolutionModal visible ineligibleIR={[reserve]} activeRoster={[active]} rosterSize={1}
            pendingPlayerName="Pickup" onActivate={vi.fn()} onCancel={vi.fn()} onDrop={drop} onDropAndActivate={drop} />
    </FeedbackProvider>)
    if (path === 'activate') fireEvent.click(button('Activate Player A'))
    const opener = button(path === 'direct' ? 'Drop Player A' : 'Drop Player B')
    // Touching just outside the button's edge presses at 335 but clicks at 321.
    tap(opener, 335, 'touch', { clientX: 321, clientY: 782 })
    return { drop, opener, dropped: path === 'direct' ? [reserve] : [active, reserve],
        question: screen.getByRole('dialog', { name: path === 'direct' ? 'Drop Player A?' : 'Drop Player B to activate Player A?' }) }
}

// Regression: two taps on one Drop button dropped the player. Browsers click the button nearest a touch, so
// the same touch again looked like a new one.
it.each(['direct', 'activate'])('keeps the %s drop pending wherever a second touch lands in the first half second, then accepts one', async path => {
    const { drop, opener, dropped, question } = chooseDrop(path)
    expect(question.textContent).toMatch(/waivers.*can’t undo/)
    for (const [time, x] of [[1150, 335], [1300, 348], [1499, 240]]) {
        drawUntil(time)
        await act(async () => { tap(approve(), x) })
        expect(drop).not.toHaveBeenCalled()
    }
    expect(question.isConnected && opener.isConnected).toBe(true)
    drawUntil(1550)
    await act(async () => { tap(approve()) })
    expect(drop).toHaveBeenCalledExactlyOnceWith(...dropped)
})

// Regression: a page that stalled as the question opened let a double tap drop the player.
it.each([
    ['before the question is drawn', 0],
    ['just after the question is drawn', 48],
    ['before the question was readable for half a second', 480],
])('ignores a touch made while the page stalls %s', async (_when, drawn) => {
    const { drop } = chooseDrop('direct')
    drawUntil(1000 + drawn)
    const touched = now + 60
    stall(700)
    // WebKit dates a touch made during the stall at its end. Chromium keeps the time of the touch.
    for (const time of [now, touched]) await act(async () => { tap(approve(), 335, 'touch', origin, time) })
    expect(drop).not.toHaveBeenCalled()
})

it('gives time to read the question after a stall, then accepts a touch', async () => {
    const { drop, dropped } = chooseDrop('direct')
    stall(700)
    for (const later of [90, 300]) {
        drawUntil(now + later)
        await act(async () => { tap(approve()) })
        expect(drop).not.toHaveBeenCalled()
    }
    drawUntil(now + 150)
    await act(async () => { tap(approve()) })
    expect(drop).toHaveBeenCalledExactlyOnceWith(...dropped)
})

it('still accepts a touch on a phone that always draws slowly', async () => {
    const { drop } = chooseDrop('direct')
    drawUntil(3000, 150)
    await act(async () => { tap(approve()) })
    expect(drop).toHaveBeenCalledOnce()
})

it('accepts a touch during a later stall once the question could be read', async () => {
    const { drop } = chooseDrop('direct')
    drawUntil(1550)
    stall(700)
    await act(async () => { tap(approve()) })
    expect(drop).toHaveBeenCalledOnce()
})

const prompt = { title: 'Drop Player A?', confirmText: 'Drop', destructive: true }

it('allows a later press in the same place and does not let a repeated approval answer the next question', async () => {
    const first = vi.fn(), second = vi.fn()
    const ask = () => {
        void feedbackBridge.api!.confirm(prompt).then(first)
        void feedbackBridge.api!.confirm({ ...prompt, title: 'Drop Player B?' }).then(second)
    }
    render(<FeedbackProvider><button onClick={ask}>Choose</button></FeedbackProvider>)
    tap(button('Choose'))
    drawUntil(1600)
    await act(async () => { tap(approve()) })
    expect(first).toHaveBeenCalledExactlyOnceWith(true)
    drawUntil(1700)
    await act(async () => { tap(approve(), 338) })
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
    const press = async (target: HTMLElement, x = 335) => {
        await act(async () => { tap(target, x, pointerType) })
        stall(100)
    }
    const opener = button('Choose')
    opener.focus()
    await press(opener)
    await press(approve())
    expect(result).not.toHaveBeenCalled()
    await press(button('Cancel'), 140)
    expect(document.activeElement).toBe(opener)
    await press(opener)
    await act(async () => { fireEvent.keyDown(document, { key: 'Escape' }) })
    expect(document.activeElement).toBe(opener)
    await press(button('Continue'))
    await press(approve())
    await press(opener)
    await press(approve(), 285)
    expect(result.mock.calls).toEqual([[false], [false], [true], [true]])
})

// Safari reports a touch just outside a button on what lies beneath it, then clicks the button.
it('accepts a touch just below the button', async () => {
    const { drop, question } = chooseDrop('direct')
    drawUntil(1600)
    await act(async () => { tap(approve(), 335, 'touch', origin, now, question) })
    expect(drop).toHaveBeenCalledOnce()
})

it('does not take the release of the long press that opened the question as approval', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const result = vi.fn()
    const ask = () => { void feedbackBridge.api!.confirm(prompt).then(result) }
    render(<FeedbackProvider><PressButton onLongPress={ask} delayLongPress={400}>Player A</PressButton></FeedbackProvider>)
    const row = button('Player A')
    fireEvent.pointerDown(row, { ...origin, pointerType: 'touch' })
    act(() => { vi.advanceTimersByTime(400) })
    expect(screen.getByText(prompt.title)).toBeTruthy()
    drawUntil(2000)
    fireEvent.pointerUp(row, { ...origin, pointerType: 'touch' })
    await act(async () => { fireEvent.click(approve(), { ...origin, detail: 1 }) })
    expect(result).not.toHaveBeenCalled()
    await act(async () => { tap(approve()) })
    expect(result).toHaveBeenCalledExactlyOnceWith(true)
})
