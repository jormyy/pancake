import type { PointerEvent } from 'react'

/** Handlers that start preparing a button's destination just before its click. A press that cannot become that click starts nothing. */
export function onPressIntent(prepare: () => void) {
    // Ctrl with a click opens a menu on a Mac.
    const opens = (event: PointerEvent<HTMLButtonElement>) => event.isPrimary && event.button === 0 && !event.ctrlKey && !event.currentTarget.disabled
    return {
        onPointerDown: (event: PointerEvent<HTMLButtonElement>) => { if (event.pointerType === 'mouse' && opens(event)) prepare() },
        // A finger or pen that lands may be starting a scroll, which is cancelled and never reaches pointerup.
        // Waiting on a timer instead gains nothing: Chrome ran one set here only after the touch had ended.
        onPointerUp: (event: PointerEvent<HTMLButtonElement>) => {
            if (event.pointerType === 'mouse' || !opens(event)) return
            // A touch that lifts elsewhere still ends on the button it began on.
            const { left, right, top, bottom } = event.currentTarget.getBoundingClientRect()
            if (event.clientX >= left && event.clientX <= right && event.clientY >= top && event.clientY <= bottom) prepare()
        },
    }
}
