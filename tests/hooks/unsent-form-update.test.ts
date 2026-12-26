// @vitest-environment happy-dom
import React from 'react'
import { act, type RenderResult } from '@testing-library/react'
import { renderDetached } from '../helpers/detached-render'
import { expect, it, vi } from 'vitest'
import { useUnsentFormUpdate } from '@/hooks/use-unsent-form-update'
import { holdPwaUpdate, isPwaUpdateHeld } from '@/lib/pwa-update-guard'

const focus = vi.hoisted(() => ({ value: true }))
vi.mock('@/lib/navigation', () => ({ useIsFocused: () => focus.value }))

function Form({ dirty }: { dirty: boolean }) {
    useUnsentFormUpdate(dirty, 'unsent form')
    return null
}

it('holds mounted unsent work across focus changes and keeps independent mutation holds', async () => {
    vi.stubGlobal('window', new EventTarget())
    let screen!: RenderResult
    let releaseMutation: (() => void) | undefined
    try {
        focus.value = true
        await act(async () => { screen = renderDetached(React.createElement(Form, { dirty: false })) })
        expect(isPwaUpdateHeld()).toBe(false)
        await act(async () => screen.rerender(React.createElement(Form, { dirty: true })))
        expect(isPwaUpdateHeld()).toBe(true)
        focus.value = false
        await act(async () => screen.rerender(React.createElement(Form, { dirty: true })))
        expect(isPwaUpdateHeld()).toBe(true)
        focus.value = true
        await act(async () => screen.rerender(React.createElement(Form, { dirty: true })))
        expect(isPwaUpdateHeld()).toBe(true)
        releaseMutation = holdPwaUpdate('pending write')
        await act(async () => screen.rerender(React.createElement(Form, { dirty: false })))
        expect(isPwaUpdateHeld()).toBe(true)
        releaseMutation()
        expect(isPwaUpdateHeld()).toBe(false)
        await act(async () => screen.rerender(React.createElement(Form, { dirty: true })))
        await act(async () => screen.unmount())
        expect(isPwaUpdateHeld()).toBe(false)
    } finally {
        releaseMutation?.()
        await act(async () => screen?.unmount())
        focus.value = true
        vi.unstubAllGlobals()
    }
})
