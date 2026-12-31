// @vitest-environment happy-dom
import React from 'react'
import { act } from '@testing-library/react'
import { renderDetached } from '../helpers/detached-render'
import { authSession, fixtureProject } from '../helpers/auth-session'
import { BOOT_SHELL_CSS, BOOT_SHELL_HTML, BOOT_SHELL_SCRIPT } from '@/constants/boot-shell'
import { BOOT_SHELL_ID } from '@/constants/boot-shell-ids'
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
})

afterEach(() => {
    vi.unstubAllGlobals()
})

function Handoff() {
    useBootShellHandoff()
    return null
}

async function mount() {
    vi.stubGlobal('document', {
        documentElement: { removeAttribute: (name: string) => { if (name === 'data-pancake-boot') bootAttrRemoved = true } },
        getElementById: () => shellInDom ? { remove: () => { shellInDom = false } } : null,
    })
    vi.stubGlobal('window', {})
    await act(async () => { renderDetached(React.createElement(Handoff)) })
}

it('paints neutral chrome instead of cached commissioner identity until an expired session renews', () => {
    localStorage.setItem('PANCAKE_SUPABASE_URL', fixtureProject)
    localStorage.setItem('pancake:league-memberships:v1:u1', JSON.stringify({
        version: 1, savedAt: Date.now(),
        value: [{ id: 'member', team_name: 'Maple City', leagues: { name: 'Sunday League' }, role: 'commissioner' }],
    }))
    const root = document.body.appendChild(document.createElement('div'))
    const paint = (session: ReturnType<typeof authSession>) => {
        localStorage.setItem('sb-auth-fixture-auth-token', JSON.stringify(session))
        root.innerHTML = `<style>${BOOT_SHELL_CSS}</style>${BOOT_SHELL_HTML}`
        const scope = { localStorage, sessionStorage }
        new Function('document', 'location', 'window', BOOT_SHELL_SCRIPT)(document, { pathname: '/roster' }, scope)
        const shell = document.getElementById(BOOT_SHELL_ID)!
        expect(shell.dataset.visible).toBe('1')
        const field = (name: string) => shell.querySelector<HTMLElement>(`[data-pbs="${name}"]`)!
        return {
            labels: ['league', 'league-compact', 'team', 'profile', 'initials'].map(name => field(name).textContent),
            showsCommissioner: getComputedStyle(field('commissioner')).display !== 'none',
        }
    }
    try {
        expect(paint(authSession('u1'))).toEqual({
            labels: ['Sunday League', 'Sunday League', 'Maple City', 'Maple City', 'MC'], showsCommissioner: true,
        })
        expect(paint(authSession('u1', Math.floor(Date.now() / 1000) - 60))).toEqual({
            labels: ['League unavailable', 'League unavailable', 'Waiting for league access', 'Profile', 'P'], showsCommissioner: false,
        })
    } finally {
        root.remove()
        document.documentElement.removeAttribute('data-pancake-boot')
    }
})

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
