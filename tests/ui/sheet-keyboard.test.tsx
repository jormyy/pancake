// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { Sheet } from '@/components/ui/Sheet'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it.each([
    { width: 375, height: 762, visible: 377 },
    { width: 440, height: 894, visible: 508 },
])('fits the sheet and reveals the focused amount when only the $width px phone’s visual viewport moves', ({ width, height, visible }) => {
    const viewport = Object.assign(new EventTarget(), { width, height, offsetTop: 0, scale: 1 })
    vi.stubGlobal('visualViewport', viewport)
    const change = (event: 'resize' | 'scroll', next: Partial<typeof viewport>) => act(() => {
        Object.assign(viewport, next)
        viewport.dispatchEvent(new Event(event))
    })
    render(<Sheet visible title="Your players, picks and FAAB" onClose={() => {}}>
        <input aria-label="FAAB" inputMode="numeric" />
    </Sheet>)
    const dialog = screen.getByRole('dialog')
    const scrim = dialog.querySelector<HTMLElement>('.scrimBottom')!
    const body = dialog.querySelector<HTMLElement>('.body')!
    const amount = screen.getByRole<HTMLInputElement>('textbox', { name: 'FAAB' })
    Object.defineProperty(scrim, 'clientHeight', { value: height })
    const covered = () => ['top', 'bottom'].map(edge => parseFloat(scrim.style.getPropertyValue(`--sheet-covered-${edge}`)) || 0)

    // happy-dom has no layout. The field starts below the shortened body, even when the page has panned.
    const bodyBottom = visible - 46
    body.scrollTop = 800
    vi.spyOn(body, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 120, width, bodyBottom - 120))
    vi.spyOn(amount, 'getBoundingClientRect').mockImplementation(() => new DOMRect(240, height - 111 - (body.scrollTop - 800), 84, 44))
    amount.focus()
    fireEvent.input(amount, { target: { value: '27' } })
    const pan = height - visible
    change('resize', { height: visible, offsetTop: pan })
    expect(covered()).toEqual([pan, 0])
    expect(amount.getBoundingClientRect().bottom).toBeLessThanOrEqual(bodyBottom)
    expect(amount.getBoundingClientRect().top).toBeGreaterThanOrEqual(120)
    const revealed = body.scrollTop
    change('scroll', { offsetTop: 0 })
    expect(covered()).toEqual([0, pan])
    expect(body.scrollTop).toBe(revealed)
    expect(document.activeElement).toBe(amount)

    amount.blur()
    change('resize', { height })
    expect(covered()).toEqual([0, 0])
    expect(amount.value).toBe('27')
    change('resize', { width: width / 2, height: height / 2, offsetTop: 100, scale: 2 })
    expect(covered()).toEqual([0, 0])
})
