// @vitest-environment happy-dom
import React from 'react'
import { act, render, type RenderResult } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { AuthScaffold } from '@/components/auth/AuthScaffold'

const viewport = vi.hoisted(() => ({ width: 0 }))

vi.mock('@/lib/window-dimensions', () => ({ useWindowDimensions: () => ({ width: viewport.width, height: 900 }) }))
vi.mock('@/components/auth/AuthHero', () => ({ AuthHero: 'auth-hero' }))
vi.mock('@/components/auth/AuthBrandMark', () => ({ AuthBrandMark: 'auth-brand' }))

async function renderAtWidth(width: number) {
    viewport.width = width
    let renderer!: RenderResult
    const props = {
        eyebrow: 'Welcome',
        title: 'Sign in',
        hero: { title: 'Your league', copy: 'Your team', proofItems: ['Draft'] },
        footer: React.createElement('a', { href: '/sign-up' }, 'Sign up'),
        children: React.createElement('input', { name: 'email' }),
    }
    await act(async () => {
        renderer = render(React.createElement(AuthScaffold, props))
    })
    const tree = renderer.container.innerHTML
    await act(async () => { renderer.unmount() })
    return tree
}

it.each([390, 560, 860, 1440])('keeps the server form structure when hydrating at %i pixels', async width => {
    expect(await renderAtWidth(width)).toEqual(await renderAtWidth(0))
})
