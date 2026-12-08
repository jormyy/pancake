import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { WebPushSettings } from '@/components/WebPushSettings'
import { notificationSwitchKeyboardProps } from '@/components/settings/NotificationSwitchKeyboard'
import { Button } from '@/components/ui'
import { setSessionOwner } from '@/lib/session-cache-registry'
import { showAlert } from '@/lib/alert'
import { disableWebPush, enableWebPush, getWebPushStatus, getWebPushPublicKey, sendTestWebPush } from '@/lib/web-push'

vi.mock('react-native', () => ({
    Platform: { OS: 'web' },
    ActivityIndicator: 'ActivityIndicator',
    StyleSheet: { create: (styles: unknown) => styles },
    Text: 'Text', View: 'View',
}))
vi.mock('@/components/ui', () => ({ Button: 'Button' }))
vi.mock('@/lib/alert', () => ({ showAlert: vi.fn() }))
vi.mock('@/lib/web-push', () => ({
    disableWebPush: vi.fn(), enableWebPush: vi.fn(), getWebPushStatus: vi.fn(),
    getWebPushPublicKey: vi.fn(async () => 'synthetic-public-key'), sendTestWebPush: vi.fn(),
    webPushDeniedHint: vi.fn(() => 'Notifications are blocked. Allow them for this site in your browser settings, then reload Pancake.'),
}))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function deferred<T>() {
    let resolve!: (value: T) => void
    let reject!: (error: Error) => void
    const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
    return { promise, resolve, reject }
}

async function mount(status: 'on' | 'off' | 'denied' | 'dismissed') {
    vi.mocked(getWebPushStatus).mockResolvedValue(status)
    const onStatusChange = vi.fn()
    let renderer!: ReactTestRenderer
    await act(async () => { renderer = create(React.createElement(WebPushSettings, { onStatusChange })) })
    const press = (title: string) => {
        const button = renderer.root.findAllByType(Button).find(node => node.props.title === title)
        expect(button).toBeDefined()
        void button!.props.onPress()
    }
    return { renderer, onStatusChange, press }
}

beforeEach(() => {
    vi.clearAllMocks()
    setSessionOwner('owner-a')
})

describe('web notification controls retain their initiating owner', () => {
    it.each(['enable', 'disable', 'test'] as const)('ignores a late %s error after an account switch', async action => {
        const pending = deferred<never>()
        const operation = action === 'enable' ? enableWebPush : action === 'disable' ? disableWebPush : sendTestWebPush
        vi.mocked(operation).mockReturnValue(pending.promise)
        const view = await mount(action === 'enable' ? 'off' : 'on')
        await act(async () => { view.press(action === 'enable' ? 'Turn on' : action === 'disable' ? 'Turn off' : 'Test') })
        setSessionOwner('owner-b')
        await act(async () => { pending.reject(new Error('Invalid or expired token')) })
        expect(showAlert).not.toHaveBeenCalled()
        await act(async () => { view.renderer.unmount() })
    })

    it('ignores a late enable error after leaving the screen', async () => {
        const pending = deferred<never>()
        vi.mocked(enableWebPush).mockReturnValue(pending.promise)
        const view = await mount('off')
        await act(async () => { view.press('Turn on') })
        await act(async () => { view.renderer.unmount() })
        await act(async () => { pending.reject(new Error('Late request failed')) })
        expect(showAlert).not.toHaveBeenCalled()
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
        let renderer!: ReactTestRenderer
        try {
            await act(async () => { renderer = create(React.createElement(WebPushSettings, { onStatusChange })) })
            expect(getWebPushStatus).toHaveBeenCalledOnce()
            hidden = true
            await act(async () => { page.dispatchEvent(new Event('visibilitychange')) })
            hidden = false
            await act(async () => { page.dispatchEvent(new Event('visibilitychange')) })
            expect(getWebPushStatus).toHaveBeenCalledTimes(2)
            const off = renderer.root.findAllByType(Button).find(node => node.props.title === 'Turn off')
            expect(off).toBeDefined()
            await act(async () => { void off!.props.onPress() })
            expect(onStatusChange).toHaveBeenLastCalledWith('off')
            await act(async () => { pending.resolve('on') })
            expect(onStatusChange).toHaveBeenLastCalledWith('off')
            expect(JSON.stringify(renderer.toJSON())).not.toContain('Push notifications are on.')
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
        const text = JSON.stringify(view.renderer.toJSON())
        expect(text).toContain('Notifications were not turned on. Registration failed')
        const retry = view.renderer.root.findAllByType(Button).find(node => node.props.title === 'Retry')
        expect(retry).toBeDefined()
        const button = view.renderer.root.findByType(Button)
        expect(button.props.loading).toBe(false)
        await act(async () => { view.press('Retry') })
        expect(view.onStatusChange.mock.calls).toEqual([['off'], ['on']])
        await act(async () => { view.renderer.unmount() })
    })

    it.each(['dismissed', 'denied'] as const)('keeps %s devices off with a next step', async status => {
        const view = await mount(status)
        const text = JSON.stringify(view.renderer.toJSON())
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
    let renderer!: ReactTestRenderer
    try {
        await act(async () => { renderer = create(React.createElement(WebPushSettings, { onStatusChange })) })
        for (let i = 0; i < 10; i += 1) {
            await act(async () => { renderer.update(React.createElement(WebPushSettings, { onStatusChange })) })
        }
        expect(getWebPushStatus).toHaveBeenCalledOnce()
        expect(getWebPushPublicKey).not.toHaveBeenCalled()
        expect(onStatusChange).toHaveBeenCalledExactlyOnceWith(status)
    } finally {
        await act(async () => { renderer.unmount() })
    }
})


describe('web switch keyboard handling', () => {
    it('toggles Space once and prevents page scrolling', () => {
        const press = vi.fn(), preventDefault = vi.fn()
        notificationSwitchKeyboardProps(press).onKeyDown?.({ key: ' ', preventDefault })
        expect(press).toHaveBeenCalledOnce()
        expect(preventDefault).toHaveBeenCalledOnce()
    })

    it.each(['Enter', 'Tab', 'ArrowDown'])('leaves %s to the existing Pressable behavior', key => {
        const press = vi.fn(), preventDefault = vi.fn()
        notificationSwitchKeyboardProps(press).onKeyDown?.({ key, preventDefault })
        expect(press).not.toHaveBeenCalled()
        expect(preventDefault).not.toHaveBeenCalled()
    })

    it('ignores held Space repeats and prevents their default scroll', () => {
        const press = vi.fn(), preventDefault = vi.fn()
        const props = notificationSwitchKeyboardProps(press)
        props.onKeyDown?.({ key: ' ', repeat: false, preventDefault })
        props.onKeyDown?.({ key: ' ', repeat: true, preventDefault })
        expect(press).toHaveBeenCalledOnce()
        expect(preventDefault).toHaveBeenCalledTimes(2)
    })

    it('does not toggle a disabled switch', () => {
        const press = vi.fn(), preventDefault = vi.fn()
        notificationSwitchKeyboardProps(press, true).onKeyDown?.({ key: ' ', preventDefault })
        expect(press).not.toHaveBeenCalled()
        expect(preventDefault).toHaveBeenCalledOnce()
    })
})
