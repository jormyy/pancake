// @vitest-environment happy-dom
import React from 'react'
import { act, render as mount, type RenderResult } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Avatar } from '@/components/Avatar'

vi.mock('@/lib/shared/api', () => ({ API_URL: 'http://localhost' }))

let screen: RenderResult
let intersect: IntersectionObserverCallback
const disconnect = vi.fn()
const observe = vi.fn()
const node = {}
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
    await act(async () => { screen = mount(render('near.png'), { createNodeMock: () => node }) })
    expect(images()).toHaveLength(0)
    expect(screen.baseElement.querySelector<HTMLElement>('span')!.textContent).toBe('TP')
    expect(screen.baseElement.querySelector<HTMLElement>('div')!.props.style).toMatchObject({ width: 44, height: 44 })
    expect(observe).toHaveBeenCalledWith(node)
    await enter()
    expect(images()[0].getAttribute('src')).toBe('near.png')
    expect(screen.baseElement.querySelector<HTMLElement>('span')!.textContent).toBe('TP')
    await act(async () => { images()[0].props.onLoad() })
    expect([...screen.baseElement.querySelectorAll<HTMLElement>('span')]).toHaveLength(0)
    await act(async () => { screen.unmount(); screen = mount(render('near.png'), { createNodeMock: () => node }) })
    expect(images()[0].getAttribute('src')).toBe('near.png')
})

it('resets eligibility on URI replacement and keeps initials after a failed image', async () => {
    await act(async () => { screen = mount(render('first.png'), { createNodeMock: () => node }) })
    await enter()
    expect(screen.baseElement.querySelector<HTMLElement>('span')!.textContent).toBe('TP')
    await act(async () => { images()[0].props.onError() })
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
    await act(async () => { screen = mount(render('fallback.png'), { createNodeMock: () => node }) })
    expect(images()[0].getAttribute('src')).toBe('fallback.png')
    expect(screen.baseElement.querySelector<HTMLElement>('span')!.textContent).toBe('TP')
})

it('keeps a cached image behind initials until this image element loads', async () => {
    await act(async () => { screen = mount(render('cached.png'), { createNodeMock: () => node }) })
    await enter()
    await act(async () => { images()[0].props.onLoad() })
    await act(async () => { screen.unmount(); screen = mount(render('cached.png'), { createNodeMock: () => node }) })
    expect(images()).toHaveLength(1)
    expect(screen.baseElement.querySelector<HTMLElement>('span')!.textContent).toBe('TP')
    await act(async () => { images()[0].props.onError() })
    expect(screen.baseElement.querySelector<HTMLElement>('span')!.textContent).toBe('TP')
})

it('ignores a previous image load after the URI changes', async () => {
    await act(async () => { screen = mount(render('old-request.png'), { createNodeMock: () => node }) })
    await enter()
    const finishOld = images()[0].props.onLoad
    await act(async () => { screen.rerender(render('new-request.png')) })
    await enter()
    await act(async () => { finishOld() })
    expect(screen.baseElement.querySelector<HTMLElement>('span')!.textContent).toBe('TP')
    expect(images()[0].getAttribute('src')).toBe('new-request.png')
})


it('reserves the profile circle until real initials are known', async () => {
    await act(async () => { screen = mount(React.createElement(Avatar, { name: '?', size: 64 })) })
    expect([...screen.baseElement.querySelectorAll<HTMLElement>('span')]).toHaveLength(0)
    const dimensions = screen.baseElement.querySelector<HTMLElement>('div')!.props.style
    await act(async () => { screen.rerender(React.createElement(Avatar, { name: 'Test Owner', size: 64 })) })
    expect(screen.baseElement.querySelector<HTMLElement>('span')!.textContent).toBe('TO')
    expect(screen.baseElement.querySelector<HTMLElement>('div')!.props.style).toEqual(dimensions)
})
