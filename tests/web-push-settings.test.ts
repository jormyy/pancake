// @vitest-environment happy-dom
import React from 'react'
import { act, fireEvent, type RenderResult } from '@testing-library/react'
import { renderDetached } from '@/tests/helpers/detached-render'
import { findAllMocks } from '@/tests/helpers/mock-host'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { WebPushSettings } from '@/components/WebPushSettings'
import { setSessionOwner } from '@/lib/session-cache-registry'
import { showAlert } from '@/lib/alert'
import { disableWebPush, enableWebPush, getWebPushStatus, getWebPushPublicKey, sendTestWebPush } from '@/lib/web-push'

vi.mock('@/components/ui', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Button: mockHost('Button') }) })
vi.mock('@/lib/alert', () => ({ showAlert: vi.fn() }))
vi.mock('@/lib/web-push', () => ({
    disableWebPush: vi.fn(), enableWebPush: vi.fn(), getWebPushStatus: vi.fn(),
    getWebPushPublicKey: vi.fn(async () => 'synthetic-public-key'), sendTestWebPush: vi.fn(),
    webPushDeniedHint: vi.fn(() => 'Notifications are blocked. Allow them for this site in your browser settings, then reload Pancake.'),
}))

/** The words a person sees: rendered text and the stand-in buttons' titles. */
const shown = (renderer: RenderResult) => [renderer.container.textContent ?? '', ...findAllMocks(renderer.baseElement, 'Button').map(node => String(node.props.title))].join(' ')

function deferred<T>() {
    let resolve!: (value: T) => void
    let reject!: (error: Error) => void
    const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
    return { promise, resolve, reject }
}

async function mount(status: 'on' | 'off' | 'denied' | 'dismissed') {
    vi.mocked(getWebPushStatus).mockResolvedValue(status)
    const onStatusChange = vi.fn()
    let renderer!: RenderResult
    await act(async () => { renderer = renderDetached(React.createElement(WebPushSettings, { onStatusChange })) })
    const press = (title: string) => {
        const button = findAllMocks(renderer.baseElement, 'Button').find(node => node.getAttribute('title') === title)
        expect(button).toBeDefined()
        void fireEvent.click(button!)
    }
    return { renderer, onStatusChange, press }
}

beforeEach(() => {
    vi.clearAllMocks()
    setSessionOwner('owner-a')
})

describe('web notification controls retain their initiating owner', () => {
    it.each(['enable', 'disable', 'test'] as const)('keeps a late %s error from the next account', async action => {
        const pending = deferred<never>()
        const operation = action === 'enable' ? enableWebPush : action === 'disable' ? disableWebPush : sendTestWebPush
        vi.mocked(operation).mockReturnValue(pending.promise)
        const view = await mount(action === 'enable' ? 'off' : 'on')
        await act(async () => { view.press(action === 'enable' ? 'Turn on' : action === 'disable' ? 'Turn off' : 'Test') })
        setSessionOwner('owner-b')
        await act(async () => { pending.reject(new Error('Invalid or expired token')) })
        expect(vi.mocked(showAlert).mock.calls).toEqual(action === 'test' ? [] : [['Check your last change', 'Your account changed before we could confirm it.']])
        await act(async () => { view.renderer.unmount() })
    })

    it('says a late enable failed after leaving the screen', async () => {
        const pending = deferred<never>()
        vi.mocked(enableWebPush).mockReturnValue(pending.promise)
        const view = await mount('off')
        await act(async () => { view.press('Turn on') })
        await act(async () => { view.renderer.unmount() })
        await act(async () => { pending.reject(new Error('Late request failed')) })
        expect(showAlert).toHaveBeenCalledExactlyOnceWith('Could not turn on notifications', 'Late request failed')
    })

    it('does not publish an old enable success to the next account', async () => {
        const pending = deferred<'on'>()
        vi.mocked(enableWebPush).mockReturnValue(pending.promise)
        const view = await mount('off')
        await act(async () => { view.press('Turn on') })
        setSessionOwner('owner-b')
        await act(async () => { pending.resolve('on') })
        expect(view.onStatusChange.mock.calls).toEqual([['off']])
        await act(async () => { view.renderer.unmount() })
    })

    it('suggests retrying a failed device test without claiming registration loss', async () => {
        const view = await mount('on')
        try {
            vi.mocked(sendTestWebPush).mockResolvedValueOnce({ sent: 0, failed: 1, pruned: 0 })
            await act(async () => { view.press('Test') })
            expect(showAlert).toHaveBeenCalledExactlyOnceWith('No notification sent', expect.stringMatching(/try again/i))
            expect(getWebPushStatus).toHaveBeenCalledTimes(2)
            expect(shown(view.renderer)).toContain('Push notifications are on.')
            vi.mocked(sendTestWebPush).mockResolvedValueOnce({ sent: 0, failed: 0, pruned: 1 })
            vi.mocked(getWebPushStatus).mockResolvedValueOnce('off')
            await act(async () => { view.press('Test') })
            expect(showAlert).toHaveBeenLastCalledWith('No notification sent', expect.stringMatching(/not registered/i))
            expect(shown(view.renderer)).toContain('Turn on')
        } finally {
            await act(async () => { view.renderer.unmount() })
        }
    })

    it('does not show the old test recovery message or start another read for the next account', async () => {
        const pending = deferred<{ sent: number; pruned: number; failed: number }>()
        vi.mocked(sendTestWebPush).mockReturnValue(pending.promise)
        const view = await mount('on')
        await act(async () => { view.press('Test') })
        setSessionOwner('owner-b')
        await act(async () => { pending.resolve({ sent: 0, pruned: 0, failed: 0 }) })
        expect(showAlert).not.toHaveBeenCalled()
        expect(getWebPushStatus).toHaveBeenCalledTimes(1)
        await act(async () => { view.renderer.unmount() })
    })

    it.each(['hidden', 'visible'])('can test and turn off when opt-in finishes while %s after backgrounding', async phase => {
        const pending = deferred<'on'>()
        vi.mocked(enableWebPush).mockReturnValueOnce(pending.promise)
        vi.mocked(sendTestWebPush).mockResolvedValueOnce({ sent: 1, failed: 0, pruned: 0 })
        vi.mocked(disableWebPush).mockResolvedValueOnce(undefined)
        const page = Object.assign(new EventTarget(), { visibilityState: 'visible' })
        vi.stubGlobal('document', page)
        const visibility = async (state: string) => {
            page.visibilityState = state
            await act(async () => { page.dispatchEvent(new Event('visibilitychange')) })
        }
        const view = await mount('off')
        try {
            await act(async () => { view.press('Turn on') })
            await visibility('hidden')
            if (phase === 'visible') await visibility('visible')
            vi.mocked(getWebPushStatus).mockResolvedValue('on')
            await act(async () => { pending.resolve('on') })
            if (phase === 'hidden') await visibility('visible')
            expect(view.onStatusChange).toHaveBeenLastCalledWith('on')
            await act(async () => { view.press('Test') })
            await act(async () => { view.press('Turn off') })
            expect(sendTestWebPush).toHaveBeenCalledOnce()
            expect(disableWebPush).toHaveBeenCalledOnce()
            expect(view.onStatusChange).toHaveBeenLastCalledWith('off')
        } finally {
            await act(async () => { view.renderer.unmount() })
            vi.unstubAllGlobals()
        }
    })

    it('ignores a status read that finishes after the device is turned off', async () => {
        const browser = new EventTarget(), page = new EventTarget()
        let hidden = false
        Object.defineProperty(page, 'visibilityState', { get: () => hidden ? 'hidden' : 'visible' })
        vi.stubGlobal('window', browser); vi.stubGlobal('document', page)
        vi.stubGlobal('navigator', {})
        const pending = deferred<'on'>()
        vi.mocked(getWebPushStatus).mockResolvedValueOnce('on').mockReturnValueOnce(pending.promise)
        vi.mocked(disableWebPush).mockResolvedValue(undefined)
        const onStatusChange = vi.fn()
        let renderer!: RenderResult
        try {
            await act(async () => { renderer = renderDetached(React.createElement(WebPushSettings, { onStatusChange })) })
            expect(getWebPushStatus).toHaveBeenCalledOnce()
            hidden = true
            await act(async () => { page.dispatchEvent(new Event('visibilitychange')) })
            hidden = false
            await act(async () => { page.dispatchEvent(new Event('visibilitychange')) })
            expect(getWebPushStatus).toHaveBeenCalledTimes(2)
            const off = findAllMocks(renderer.baseElement, 'Button').find(node => node.getAttribute('title') === 'Turn off')
            expect(off).toBeDefined()
            await act(async () => { void fireEvent.click(off!) })
            expect(onStatusChange).toHaveBeenLastCalledWith('off')
            await act(async () => { pending.resolve('on') })
            expect(onStatusChange).toHaveBeenLastCalledWith('off')
            expect(renderer.baseElement.textContent).not.toContain('Push notifications are on.')
        } finally {
            await act(async () => { renderer.unmount() })
            vi.unstubAllGlobals()
        }
    })

    it('shows a registration failure inline with Retry and no alert', async () => {
        vi.mocked(enableWebPush).mockRejectedValueOnce(new Error('Registration failed')).mockResolvedValueOnce('on')
        const view = await mount('off')
        await act(async () => { view.press('Turn on') })
        expect(showAlert).not.toHaveBeenCalled()
        const text = shown(view.renderer)
        expect(text).toContain('Notifications were not turned on. Registration failed')
        const retry = findAllMocks(view.renderer.baseElement, 'Button').find(node => node.getAttribute('title') === 'Retry')
        expect(retry).toBeDefined()
        const [button] = findAllMocks(view.renderer.baseElement, 'Button')
        expect(button.props.loading).toBe(false)
        await act(async () => { view.press('Retry') })
        expect(view.onStatusChange.mock.calls).toEqual([['off'], ['on']])
        await act(async () => { view.renderer.unmount() })
    })

    it.each(['dismissed', 'denied'] as const)('keeps %s devices off with a next step', async status => {
        const view = await mount(status)
        const text = shown(view.renderer)
        expect(text).not.toContain('Push notifications are on.')
        expect(text).not.toContain('Turn off')
        expect(text).toContain(status === 'dismissed' ? 'Tap Turn on to try again.' : 'browser settings')
        await act(async () => { view.renderer.unmount() })
    })
})

it.each(['hidden', 'offline'])('does not warm push configuration during %s entry', async mode => {
    const browser = new EventTarget(), page = new EventTarget()
    let hidden = mode === 'hidden', online = mode !== 'offline'
    Object.defineProperty(page, 'visibilityState', { get: () => hidden ? 'hidden' : 'visible' })
    vi.stubGlobal('window', browser); vi.stubGlobal('document', page)
    vi.stubGlobal('navigator', { get onLine() { return online } })
    const view = await mount('off')
    try {
        expect(getWebPushStatus).not.toHaveBeenCalled()
        expect(getWebPushPublicKey).not.toHaveBeenCalled()
        hidden = false; online = true
        await act(async () => { page.dispatchEvent(new Event('visibilitychange')); browser.dispatchEvent(new Event('online')) })
        expect(getWebPushStatus).toHaveBeenCalledOnce()
        expect(getWebPushPublicKey).not.toHaveBeenCalled()
    } finally {
        await act(async () => { view.renderer.unmount() })
        vi.unstubAllGlobals()
    }
})

it.each(['needs-install', 'unsupported', 'denied'] as const)('does not read push configuration for %s browsers', async status => {
    vi.mocked(getWebPushStatus).mockResolvedValue(status)
    const onStatusChange = vi.fn()
    let renderer!: RenderResult
    try {
        await act(async () => { renderer = renderDetached(React.createElement(WebPushSettings, { onStatusChange })) })
        for (let i = 0; i < 10; i += 1) {
            await act(async () => { renderer.rerender(React.createElement(WebPushSettings, { onStatusChange })) })
        }
        expect(getWebPushStatus).toHaveBeenCalledOnce()
        expect(getWebPushPublicKey).not.toHaveBeenCalled()
        expect(onStatusChange).toHaveBeenCalledExactlyOnceWith(status)
    } finally {
        await act(async () => { renderer.unmount() })
    }
})

