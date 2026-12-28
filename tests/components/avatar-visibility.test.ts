// @vitest-environment happy-dom
import React from 'react'
import { reactPropsOf } from '@/tests/helpers/dom-tree'
import { act, render as mount, type RenderResult, fireEvent } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Avatar } from '@/components/Avatar'

vi.mock('@/lib/shared/api', () => ({ API_URL: 'http://localhost' }))

let screen: RenderResult
let intersect: IntersectionObserverCallback
const disconnect = vi.fn()
const observe = vi.fn()
const render = (uri: string) => React.createElement(Avatar, { name: 'Test Player', uri, size: 44 })
const images = () => [...screen.baseElement.querySelectorAll<HTMLElement>('img')]
const enter = async () => { await act(async () => { intersect([{ isIntersecting: true }] as IntersectionObserverEntry[], {} as IntersectionObserver) }) }

beforeEach(() => {
    vi.clearAllMocks()
    vi.stubGlobal('IntersectionObserver', class {
        constructor(callback: IntersectionObserverCallback, options: IntersectionObserverInit) {
            intersect = callback
            expect(options.rootMargin).toBe('128px')
        }
        observe = observe
        disconnect = disconnect
    })
})
afterEach(async () => {
    await act(async () => { screen?.unmount() })
    vi.unstubAllGlobals()
})

it('keeps initials and dimensions until the image enters the viewport margin', async () => {
    await act(async () => { screen = mount(render('near.png')) })
    expect(images()).toHaveLength(0)
    expect(screen.baseElement.querySelector<HTMLElement>('span')!.textContent).toBe('TP')
    expect([screen.container.querySelector<HTMLElement>('div')!.style.width, screen.container.querySelector<HTMLElement>('div')!.style.height]).toEqual(['44px', '44px'])
    expect(observe).toHaveBeenCalledWith(screen.container.firstElementChild)
    await enter()
    expect(images()[0].getAttribute('src')).toBe('near.png')
    expect(screen.baseElement.querySelector<HTMLElement>('span')!.textContent).toBe('TP')
    await act(async () => { fireEvent.load(images()[0]) })
    expect([...screen.baseElement.querySelectorAll<HTMLElement>('span')]).toHaveLength(0)
    await act(async () => { screen.unmount(); screen = mount(render('near.png')) })
    expect(images()[0].getAttribute('src')).toBe('near.png')
})

it('resets eligibility on URI replacement and keeps initials after a failed image', async () => {
    await act(async () => { screen = mount(render('first.png')) })
    await enter()
    expect(screen.baseElement.querySelector<HTMLElement>('span')!.textContent).toBe('TP')
    await act(async () => { fireEvent.error(images()[0]) })
    expect(images()).toHaveLength(0)
    expect(screen.baseElement.querySelector<HTMLElement>('span')!.textContent).toBe('TP')
    await act(async () => { screen.rerender(render('replacement.png')) })
    expect(images()).toHaveLength(0)
    await enter()
    expect(images()[0].getAttribute('src')).toBe('replacement.png')
    expect(screen.baseElement.querySelector<HTMLElement>('span')!.textContent).toBe('TP')
})

it('loads immediately when intersection observation is unavailable', async () => {
    vi.stubGlobal('IntersectionObserver', undefined)
    await act(async () => { screen = mount(render('fallback.png')) })
    expect(images()[0].getAttribute('src')).toBe('fallback.png')
    expect(screen.baseElement.querySelector<HTMLElement>('span')!.textContent).toBe('TP')
})

it('keeps a cached image behind initials until this image element loads', async () => {
    await act(async () => { screen = mount(render('cached.png')) })
    await enter()
    await act(async () => { fireEvent.load(images()[0]) })
    await act(async () => { screen.unmount(); screen = mount(render('cached.png')) })
    expect(images()).toHaveLength(1)
    expect(screen.baseElement.querySelector<HTMLElement>('span')!.textContent).toBe('TP')
    await act(async () => { fireEvent.error(images()[0]) })
    expect(screen.baseElement.querySelector<HTMLElement>('span')!.textContent).toBe('TP')
})

it('ignores a previous image load after the URI changes', async () => {
    await act(async () => { screen = mount(render('old-request.png')) })
    await enter()
    const finishOld = reactPropsOf(images()[0]).onLoad
    await act(async () => { screen.rerender(render('new-request.png')) })
    await enter()
    await act(async () => { finishOld() })
    expect(screen.baseElement.querySelector<HTMLElement>('span')!.textContent).toBe('TP')
    expect(images()[0].getAttribute('src')).toBe('new-request.png')
})


it('reserves the profile circle until real initials are known', async () => {
    await act(async () => { screen = mount(React.createElement(Avatar, { name: '?', size: 64 })) })
    expect([...screen.baseElement.querySelectorAll<HTMLElement>('span')]).toHaveLength(0)
    const dimensions = screen.container.querySelector<HTMLElement>('div')!.getAttribute('style')
    await act(async () => { screen.rerender(React.createElement(Avatar, { name: 'Test Owner', size: 64 })) })
    expect(screen.baseElement.querySelector<HTMLElement>('span')!.textContent).toBe('TO')
    expect(screen.container.querySelector<HTMLElement>('div')!.getAttribute('style')).toEqual(dimensions)
})
