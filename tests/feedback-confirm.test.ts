// @vitest-environment happy-dom
import React from 'react'
import { jsx } from 'react/jsx-runtime'
import { act, render, type RenderResult } from '@testing-library/react'
import { findAllMocks } from '@/tests/helpers/mock-host'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FeedbackProvider, feedbackBridge } from '@/components/ui/feedback'

const environment = vi.hoisted(() => ({ reduced: false }))
vi.mock('@/lib/window-dimensions', () => ({ useWindowDimensions: () => ({ width: 390 }) }))
vi.mock('@/components/ui/ModalLayer', () => ({ ModalLayer: ({ children, ...props }: React.PropsWithChildren<Record<string, unknown>>) => React.createElement('dialog', props, children) }))
vi.mock('@/components/ui/MaterialIcons', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ default: mockHost('Icon') }) })
vi.mock('@/components/Motion', () => ({ useReducedMotion: () => environment.reduced }))
vi.mock('@/components/ui/Button', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Button: mockHost('Button') }) })
let renderer: RenderResult | undefined
const modal = () => [...renderer!.baseElement.querySelectorAll<HTMLElement>('dialog')][0]
const press = (title: string) => findAllMocks(renderer!.baseElement, 'Button')
    .find(button => button.props.title === title)!.props.onClick()
const firstText = () => [...renderer!.baseElement.querySelectorAll<HTMLElement>('span')][0].textContent
const mount = async () => { await act(async () => { renderer = render(jsx(FeedbackProvider, { children: null })) }) }
const request = async (title = 'First') => {
    let promise!: Promise<boolean>
    await act(async () => { promise = feedbackBridge.api!.confirm({ title }) })
    return { promise }
}

beforeEach(() => { environment.reduced = false })
afterEach(() => { act(() => renderer?.unmount()); renderer = undefined })

describe('confirmation dismissal', () => {
    it.each([true, false])('settles %s immediately after the unanimated web dialog unmounts', async result => {
        await mount()
        const { promise } = await request()
        const settled = vi.fn(() => expect(modal()).toBeUndefined())
        void promise.then(settled)
        expect(modal().props.animationType).toBeUndefined()
        await act(async () => { press(result ? 'Confirm' : 'Cancel') })
        expect(settled).toHaveBeenCalledWith(result)
        expect(modal()).toBeUndefined()
        await expect(promise).resolves.toBe(result)
    })

    it.each([true, false])('uses no web animation when reduced motion is %s', async reduced => {
        environment.reduced = reduced
        await mount()
        const { promise } = await request()
        expect(modal().props.animationType).toBeUndefined()
        await act(async () => { press('Confirm') })
        await expect(promise).resolves.toBe(true)
        expect(modal()).toBeUndefined()
    })

    it('queues overlapping requests and ignores repeated close events', async () => {
        await mount()
        const first = await request('First')
        const second = await request('Second')
        const settled: boolean[] = []
        void first.promise.then(value => { settled.push(value) })
        void second.promise.then(value => { settled.push(value) })
        expect(firstText()).toBe('First')
        await act(async () => { press('Confirm'); press('Cancel') })
        expect(settled).toEqual([true])
        expect(firstText()).toBe('Second')
        const closeSecond = modal().props.onRequestClose
        await act(async () => { closeSecond() })
        expect(settled).toEqual([true, false])
        expect(modal()).toBeUndefined()
        await act(async () => { closeSecond(); closeSecond() })
        expect(settled).toEqual([true, false])
    })

    it('cancels active and queued requests when the provider unmounts', async () => {
        await mount()
        const api = feedbackBridge.api!
        const first = await request()
        const second = await request('Second')
        const firstSettled = vi.fn()
        const secondSettled = vi.fn()
        void first.promise.then(firstSettled)
        void second.promise.then(secondSettled)
        await act(async () => { renderer!.unmount(); renderer = undefined })
        expect(firstSettled).toHaveBeenCalledWith(false)
        expect(secondSettled).toHaveBeenCalledWith(false)
        expect(feedbackBridge.api).toBeNull()
        await expect(api.confirm({ title: 'After unmount' })).resolves.toBe(false)
    })
})
