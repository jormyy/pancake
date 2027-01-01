// @vitest-environment happy-dom
import React, { Suspense, lazy } from 'react'
import { act, type RenderResult } from '@testing-library/react'
import { renderDetached } from '@/tests/helpers/detached-render'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AuthHydrationFrame, useAuthRouteReady } from '@/components/auth/AuthHydrationFrame'


let screen: RenderResult
let documentPresent: boolean
const remove = vi.fn(() => { documentPresent = false })

beforeEach(() => {
    documentPresent = true
    remove.mockClear()
    vi.stubGlobal('document', { getElementById: () => documentPresent ? { remove } : null })
})
afterEach(async () => { await act(async () => screen?.unmount()); vi.unstubAllGlobals() })

it.each(['sign-in', 'sign-up'])('keeps the document form until the lazy %s route mounts', async route => {
    let finish!: (module: { default: React.ComponentType }) => void
    const Route = lazy(() => new Promise<{ default: React.ComponentType }>(resolve => { finish = resolve }))
    function ReadyForm() {
        useAuthRouteReady()
        return React.createElement('input', { name: 'email' })
    }
    await act(async () => {
        screen = renderDetached(React.createElement(AuthHydrationFrame, { route },
            React.createElement(Suspense, { fallback: null }, React.createElement(Route))))
    })
    expect(documentPresent).toBe(true)
    expect(remove).not.toHaveBeenCalled()
    const pending = screen.baseElement.querySelector<HTMLElement>('[aria-busy="true"]')!
    expect(pending.hasAttribute('inert')).toBe(true)
    expect(pending.style.visibility).toBe('hidden')
    expect([...screen.baseElement.querySelectorAll<HTMLElement>('input')]).toHaveLength(0)
    await act(async () => { finish({ default: ReadyForm }) })
    expect(documentPresent).toBe(false)
    expect(remove).toHaveBeenCalledOnce()
    const live = screen.baseElement.querySelector<HTMLElement>('[aria-busy="false"]')!
    expect(live.style.visibility).toBe('')
    expect(live.querySelector('input')!.closest('[inert]')).toBeNull()
    expect([...screen.baseElement.querySelectorAll<HTMLElement>('input')]).toHaveLength(1)
})

it('leaves a non-auth route visible from its first render', async () => {
    await act(async () => {
        screen = renderDetached(React.createElement(AuthHydrationFrame, { route: null }, React.createElement('main')))
    })
    expect(remove).not.toHaveBeenCalled()
    expect([...screen.baseElement.querySelectorAll('[inert]')]).toHaveLength(0)
    expect(screen.baseElement.querySelector<HTMLElement>('main')!.parentElement?.style.visibility).toBe('')
})

it('keeps client-rendered auth routes visible when cached Home has no document form', async () => {
    documentPresent = false
    await act(async () => {
        screen = renderDetached(React.createElement(AuthHydrationFrame, { route: 'sign-in' }, React.createElement('input')))
    })
    expect(screen.baseElement.querySelector<HTMLElement>('[aria-busy="false"]')!).toBeDefined()
    expect(screen.baseElement.querySelector<HTMLElement>('input')!.parentElement?.style.visibility).toBe('')
})
