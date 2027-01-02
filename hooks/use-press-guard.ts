import { type MouseEvent, useCallback, useLayoutEffect, useRef } from 'react'

const CONTROL = 'button, a[href], input, select, textarea'
const STATES = ['aria-disabled', 'aria-checked', 'aria-pressed', 'aria-selected']
// Safari reports a tap just outside a control on what lies beneath it, then clicks the control.
const BESIDE_PX = 24

/** Each control the press can click, as it read when the press began. */
type Press = { beside: boolean; controls: Map<Element, string> }
const NOTHING: Press = { beside: false, controls: new Map() }

const controlAt = (target: EventTarget | null) => target instanceof Element ? target.closest(CONTROL) : null

/** What pressing the control does, as far as the page says. Empty while it is off. */
function reads(control: Element, beside: boolean) {
    if (control.matches(':disabled')) return ''
    const box = control.getBoundingClientRect()
    return [control.getAttribute('aria-label') ?? control.textContent, ...STATES.map(state => control.getAttribute(state)),
        beside ? `${Math.round(box.left)},${Math.round(box.top)}` : ''].join('|')
}

function isBeside(control: Element, { clientX, clientY }: PointerEvent) {
    const box = control.getBoundingClientRect()
    return box.width > 0 && Math.hypot(Math.max(box.left - clientX, clientX - box.right, 0), Math.max(box.top - clientY, clientY - box.bottom, 0)) <= BESIDE_PX
}

function pressAt(event: PointerEvent): Press {
    const control = controlAt(event.target)
    const beside = !control
    const controls = control ? [control] : [...document.querySelectorAll(CONTROL)].filter(other => isBeside(other, event))
    return { beside, controls: new Map(controls.map(each => [each, reads(each, beside)])) }
}

/**
 * Stops a click whose press began on a different control, or on one that was off or read differently then. Spread it on
 * the element that holds the controls. WebKit can send a tap's click under another pointer id, so the ids are not compared.
 */
export function usePressGuard() {
    const held = useRef(new Map<number, Press | null>())
    const ended = useRef<Press | null | undefined>(undefined)
    useLayoutEffect(() => {
        const presses = held.current
        const begin = (event: PointerEvent) => {
            // A screen reader's press has no size, and WebKit can send it with the wrong target.
            presses.set(event.pointerId, event.width === 0 && event.height === 0 ? null : pressAt(event))
        }
        const end = (event: PointerEvent) => {
            const press = presses.get(event.pointerId)
            ended.current = press === undefined ? NOTHING : press
            presses.delete(event.pointerId)
        }
        const cancel = (event: PointerEvent) => { presses.delete(event.pointerId) }
        window.addEventListener('pointerdown', begin, true)
        window.addEventListener('pointerup', end, true)
        window.addEventListener('pointercancel', cancel, true)
        return () => {
            window.removeEventListener('pointerdown', begin, true)
            window.removeEventListener('pointerup', end, true)
            window.removeEventListener('pointercancel', cancel, true)
            presses.clear()
            ended.current = undefined
        }
    }, [])
    const onClickCapture = useCallback((event: MouseEvent) => {
        // Keyboard clicks have no press.
        if (event.detail === 0) return
        const press = ended.current === undefined ? [...held.current.values()].at(-1) : ended.current
        ended.current = undefined
        const control = controlAt(event.target)
        if (press === null || !control) return
        const unchanged = press && [...press.controls].every(([each, then]) => reads(each, press.beside) === then)
        if (unchanged && press.controls.get(control)) return
        event.preventDefault()
        event.stopPropagation()
    }, [])
    return { onClickCapture }
}
