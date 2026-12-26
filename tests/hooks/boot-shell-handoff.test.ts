// @vitest-environment happy-dom
import React from 'react'
import { act } from '@testing-library/react'
import { renderDetached } from '../helpers/detached-render'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

let authLoading = false

vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ loading: authLoading }) }))

const { useBootShellHandoff } = await import('@/hooks/use-boot-shell-handoff')

let shellInDom = true
let bootAttrRemoved = false

beforeEach(() => {
    authLoading = false
    shellInDom = true
    bootAttrRemoved = false
    vi.stubGlobal('document', {
        documentElement: { removeAttribute: (name: string) => { if (name === 'data-pancake-boot') bootAttrRemoved = true } },
        getElementById: () => shellInDom ? { remove: () => { shellInDom = false } } : null,
    })
    vi.stubGlobal('window', {})
})

afterEach(() => {
    vi.unstubAllGlobals()
})

function Handoff() {
    useBootShellHandoff()
    return null
}

async function mount() {
    await act(async () => { renderDetached(React.createElement(Handoff)) })
}

it('removes the boot shell immediately when auth finishes loading', async () => {
    await mount()
    expect(shellInDom).toBe(false)
    expect(bootAttrRemoved).toBe(true)
})

it('keeps the boot shell while auth is still loading', async () => {
    authLoading = true
    await mount()
    expect(shellInDom).toBe(true)
    expect(bootAttrRemoved).toBe(false)
})
