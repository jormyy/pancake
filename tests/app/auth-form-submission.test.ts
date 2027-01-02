// @vitest-environment happy-dom
import React from 'react'
import { act, render, type RenderResult } from '@testing-library/react'
import { textHosts } from '@/tests/helpers/dom-tree'
import { findAllMocks, findMock } from '@/tests/helpers/mock-host'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isPwaUpdateHeld } from '@/lib/pwa-update-guard'
import SignInScreen from '@/app/(auth)/sign-in'
import SignUpScreen from '@/app/(auth)/sign-up'
import ChangePasswordScreen from '@/components/screens/modals/change-password'

const mocks = vi.hoisted(() => ({ signIn: vi.fn(), signUp: vi.fn(), changePassword: vi.fn(), back: vi.fn(), success: vi.fn() }))

vi.mock('@/lib/navigation', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ useIsFocused: () => true, Link: mockHost('Link'), Stack: { Screen: () => null } }) })
vi.mock('@/components/ui', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Input: mockHost('Input'), Button: mockHost('Button'), usePageMetrics: () => ({ padX: 16 }) }) })
vi.mock('@/components/ui/ModalScreen', () => ({
    ModalScreen: ({ actions, children }: React.PropsWithChildren<{ actions: React.ReactNode }>) => React.createElement('div', null, actions, children),
}))
vi.mock('@/components/auth/AuthScaffold', () => ({ AuthScaffold: ({ children }: React.PropsWithChildren) => children }))
vi.mock('@/components/ui/useGoBack', () => ({ useGoBack: () => mocks.back }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ loading: false, restorationStatus: null }) }))
vi.mock('@/lib/supabase', () => ({ readStoredAuthState: () => ({ status: 'missing' }) }))
vi.mock('@/lib/auth', () => ({ signIn: mocks.signIn, signUp: mocks.signUp, changePassword: mocks.changePassword }))
vi.mock('@/lib/alert', () => ({ showSuccess: mocks.success }))


const forms = [
    { name: 'sign in', Screen: SignInScreen, request: mocks.signIn, values: { Email: 'manager@example.test', Password: 'old-password' } },
    { name: 'sign up', Screen: SignUpScreen, request: mocks.signUp, values: {
        'Display name': 'Manager', Username: 'manager', Email: 'manager@example.test', Password: 'new-password',
    } },
    { name: 'change password', Screen: ChangePasswordScreen, request: mocks.changePassword, values: {
        'Current password': 'old-password', 'New password': 'new-password', 'Confirm new password': 'new-password',
    } },
]

describe('auth form submission', () => {
    let screen: RenderResult | null = null

    beforeEach(() => { vi.resetAllMocks(); vi.stubGlobal('window', new EventTarget()) })
    afterEach(async () => { await act(async () => screen?.unmount()); screen = null; vi.unstubAllGlobals() })

    const fill = async (label: string, value: string) => {
        await act(async () => findAllMocks(screen!.baseElement, 'Input').find((node) => node.props.label === label)!.props.onChange(value))
    }
    const submit = () => findAllMocks(screen!.baseElement, 'Input').find((node) => node.props.onSubmit)!.props.onSubmit() as Promise<void>
    const button = () => findMock(screen!.baseElement, 'Button')

    it.each(forms)('admits one $name request across keyboard and button submissions', async ({ Screen, request, values }) => {
        let finish!: () => void
        request.mockReturnValue(new Promise<void>((resolve) => { finish = resolve }))
        await act(async () => { screen = render(React.createElement(Screen)) })
        for (const [label, value] of Object.entries(values)) await fill(label, value)
        let first!: Promise<void>
        await act(async () => { first = submit(); void button().props.onClick() })
        expect(button().props.loading).toBe(true)
        expect(isPwaUpdateHeld()).toBe(true)
        await act(async () => { void submit() })
        const requestCount = request.mock.calls.length
        await act(async () => { finish(); await first })
        expect(requestCount).toBe(1)
        expect(button().props.loading).toBe(false)
        expect(findAllMocks(screen!.baseElement, 'Input').every(node => node.props.value === '')).toBe(true)
        expect(isPwaUpdateHeld()).toBe(false)
        if (request === mocks.changePassword) {
            expect(mocks.success).toHaveBeenCalledOnce()
            expect(mocks.back).toHaveBeenCalledOnce()
        }
    })

    it('does not dismiss another editor when a password change finishes after Back', async () => {
        const reply = Promise.withResolvers<void>()
        mocks.changePassword.mockReturnValueOnce(reply.promise)
        screen = render(React.createElement(ChangePasswordScreen))
        for (const [label, value] of Object.entries(forms[2].values)) await fill(label, value)
        let saving!: Promise<void>
        await act(async () => { saving = submit() })
        expect(mocks.changePassword).toHaveBeenCalledOnce()
        screen.unmount()
        screen = render(React.createElement(ChangePasswordScreen))
        await fill('Current password', 'another-entry')
        await act(async () => { reply.resolve(); await saving })
        expect(mocks.back).not.toHaveBeenCalled()
        expect(mocks.success).toHaveBeenCalledOnce()
        expect(findAllMocks(screen.baseElement, 'Input').find(node => node.props.label === 'Current password')!.props.value).toBe('another-entry')
    })

    it.each(forms)('allows $name correction and retry after validation or server failure', async ({ Screen, request, values }) => {
        request.mockRejectedValueOnce(new Error('Request failed')).mockResolvedValueOnce(undefined)
        await act(async () => { screen = render(React.createElement(Screen)) })
        await act(async () => { await submit() })
        expect(request).not.toHaveBeenCalled()
        for (const [label, value] of Object.entries(values)) await fill(label, value)
        await act(async () => { await submit() })
        expect(button().props.loading).toBe(false)
        expect(textHosts(screen!.baseElement).some((node) => node.textContent === 'Request failed')
            || findAllMocks(screen!.baseElement, 'Input').some((node) => node.props.error === 'Request failed')).toBe(true)
        await act(async () => { await submit() })
        expect(request).toHaveBeenCalledTimes(2)
    })
})
