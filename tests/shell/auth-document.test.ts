// @vitest-environment happy-dom
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { fireEvent, render, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import { AuthDocumentForm } from '@/components/auth/AuthDocumentForm'
import { AuthHydrationFrame } from '@/components/auth/AuthHydrationFrame'
import SignIn from '@/app/(auth)/sign-in'
import SignUp from '@/app/(auth)/sign-up'
import { isPwaUpdateHeld } from '@/lib/pwa-update-guard'

const auth = vi.hoisted(() => ({ signIn: vi.fn(), signUp: vi.fn(), session: null as object | null }))
vi.mock('@/lib/auth', () => auth)
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ loading: false, session: auth.session, restorationStatus: 'missing' }) }))
vi.mock('@/lib/supabase', () => ({ readStoredAuthState: () => ({ status: auth.session ? 'valid' : 'missing' }) }))
vi.mock('@/components/ui', async () => ({ ...await import('@/components/ui/Button'), ...await import('@/components/ui/Input') }))

const h = React.createElement
const routes = ['sign-in', 'sign-up'] as const
const markup = (pathname: string) => renderToStaticMarkup(h(MemoryRouter, null, h(AuthDocumentForm, { pathname })))
function open(route: string, address = `/${route}`) {
    window.history.replaceState(null, '', address)
    document.body.innerHTML = markup(`/${route}`)
    const form = document.getElementById('pancake-auth-document')!
    expect(form.hasAttribute('inert')).toBe(true)
    expect(form.getAttribute('aria-busy')).toBe('true')
    expect(form.querySelector('form, [name], [type=submit]')).toBeNull()
    expect(form.querySelector('input')!.placeholder).toBe(route === 'sign-in' ? 'you@example.com' : 'Maple Manager')
    new Function('window', 'document', document.querySelector('script')!.textContent!)(window, document)
    return form
}
function mount(route: string) {
    return render(h(MemoryRouter, null, h(AuthHydrationFrame, { route }, h(route === 'sign-in' ? SignIn : SignUp))))
}
function complete(form: HTMLElement) {
    const inputs = [...form.querySelectorAll('input')]
    const values = ['Manager', 'MANAGER', 'user@example.test', 'test-only']
    inputs.forEach((field, i) => fireEvent.input(field, { target: { value: values.at(i - inputs.length) } }))
    return inputs.at(-1)!
}

afterEach(() => {
    window.dispatchEvent(new Event('unhandledrejection'))
    document.body.replaceChildren()
    auth.session = null
    vi.resetAllMocks()
})

it.each(routes)('reserves the real form outside the lazy root on %s', route => {
    const form = open(route)
    expect(form.hasAttribute('inert')).toBe(false)
    expect(form.querySelector('a')!.pathname).toBe(route === 'sign-in' ? '/sign-up' : '/sign-in')
    fireEvent.click(form.querySelector('button')!)
    expect(form.querySelector('[aria-live]')!.textContent).toBe('Please fill in all fields.')
    const first = form.querySelector('input')!
    first.focus()
    fireEvent.input(first, { target: { value: 'a' } })
    expect(isPwaUpdateHeld()).toBe(true)
    const screen = mount(route)
    expect(form.isConnected).toBe(false)
    expect(screen.container.querySelector('input')!.value).toBe('a')
    expect(document.activeElement).toBe(screen.container.querySelector('input'))
    expect(screen.getByText('Please fill in all fields.')).toBeDefined()
    expect(isPwaUpdateHeld()).toBe(true)
    screen.unmount()
    expect(isPwaUpdateHeld()).toBe(false)
})

// Bug: /sign-in/ and /sign-up/ serve the same page, but the app passes no auth route there, so the form stayed on top for good.
it.each(routes)('leaves no overlay on /%s/ and the form below it works', route => {
    open(route, `/${route}/`)
    const screen = render(h(MemoryRouter, null, h(AuthHydrationFrame, { route: null }, h(route === 'sign-in' ? SignIn : SignUp))))
    expect(document.getElementById('pancake-auth-document')).toBeNull()
    complete(screen.container)
    const button = screen.getByRole('button')
    expect(button.closest('[inert]')).toBeNull()
    fireEvent.click(button)
    expect(route === 'sign-in' ? auth.signIn : auth.signUp).toHaveBeenCalledOnce()
})

it('does not add an auth document to authenticated routes', () => {
    expect(markup('/profile')).toBe('')
})

it.each(['error', 'unhandledrejection'])('releases the document form when startup fails: %s', event => {
    const form = open('sign-in')
    complete(form)
    fireEvent.click(form.querySelector('button')!)
    expect(isPwaUpdateHeld()).toBe(true)
    window.dispatchEvent(new Event(event))
    expect(form.isConnected).toBe(false)
    expect(isPwaUpdateHeld()).toBe(false)
    mount('sign-in')
    expect(auth.signIn).not.toHaveBeenCalled()
})

it.each(routes)('hands one early %s submit to the live handler, never during composition', route => {
    const form = open(route)
    const password = complete(form)
    fireEvent.keyDown(password, { key: 'Enter', isComposing: true })
    expect(form.querySelector('button')!.disabled).toBe(false)
    fireEvent.keyDown(password, { key: 'Enter' })
    fireEvent.click(form.querySelector('button')!)
    const request = route === 'sign-in' ? auth.signIn : auth.signUp
    request.mockReturnValue(new Promise(() => {}))
    expect(request).not.toHaveBeenCalled()
    const screen = mount(route)
    expect(request).toHaveBeenCalledExactlyOnceWith('user@example.test', 'test-only', ...route === 'sign-up' ? ['manager', 'Manager'] : [])
    expect(screen.getByRole('button').hasAttribute('disabled')).toBe(true)
})

it.each(['route', 'account', 'edit'])('does not submit after an early %s change', change => {
    const form = open('sign-in')
    const password = complete(form)
    fireEvent.click(form.querySelector('button')!)
    expect(form.querySelector('button')!.disabled).toBe(true)
    if (change === 'account') auth.session = {}
    if (change === 'route') window.history.replaceState(null, '', '/sign-up')
    if (change === 'edit') fireEvent.input(password, { target: { value: 'changed' } })
    const screen = mount(change === 'route' ? 'sign-up' : 'sign-in')
    expect(auth.signIn).not.toHaveBeenCalled()
    expect(auth.signUp).not.toHaveBeenCalled()
    if (change !== 'edit') expect([...screen.container.querySelectorAll('input')].every(input => !input.value)).toBe(true)
})

it.each([
    { route: 'sign-in', button: 2, gesture: 'secondary click' },
    { route: 'sign-up', button: 0, gesture: 'long press opening a context menu' },
])('hands Enter to $route after a $gesture without pointerup', ({ route, button }) => {
    const form = open(route)
    const field = form.querySelector('input')!
    fireEvent.pointerDown(field, { button })
    if (button === 0) fireEvent.contextMenu(field)
    fireEvent.keyDown(complete(form), { key: 'Enter' })
    const request = route === 'sign-in' ? auth.signIn : auth.signUp
    request.mockReturnValue(new Promise(() => {}))
    mount(route)
    expect(request).toHaveBeenCalledOnce()
    expect(form.isConnected).toBe(false)
})

it('keeps a press spanning the route mount on its original button', async () => {
    const form = open('sign-in')
    const button = form.querySelector('button')!
    fireEvent.pointerDown(button)
    const screen = mount('sign-in')
    expect(form.isConnected).toBe(true)
    fireEvent.pointerUp(button)
    fireEvent.click(button)
    expect(await within(screen.container).findByText('Please fill in all fields.')).toBeDefined()
    expect(form.isConnected).toBe(false)
})

// WebKit ends a native drag with neither pointerup nor pointercancel, so dragstart is the last event of the press.
it.each([
    { route: 'sign-in', when: 'before the app mounts' },
    { route: 'sign-up', when: 'before the app mounts' },
    { route: 'sign-in', when: 'while the mounted app waits' },
    { route: 'sign-up', when: 'while the mounted app waits' },
])('hands one submit over on $route after a drag $when', async ({ route, when }) => {
    const form = open(route)
    const link = form.querySelector('a')!
    const request = route === 'sign-in' ? auth.signIn : auth.signUp
    request.mockReturnValue(new Promise(() => {}))
    fireEvent.keyDown(complete(form), { key: 'Enter' })
    fireEvent.pointerDown(link)
    if (when === 'before the app mounts') fireEvent.dragStart(link)
    mount(route)
    if (when === 'while the mounted app waits') {
        expect(form.isConnected).toBe(true)
        fireEvent.dragStart(link)
    }
    await vi.waitFor(() => expect(request).toHaveBeenCalledOnce())
    expect(form.isConnected).toBe(false)
})

it.each(['ctrlKey', 'metaKey', 'altKey'])('does not hold the handoff for Space with %s on the submit button', modifier => {
    const form = open('sign-in')
    fireEvent.keyDown(form.querySelector('button')!, { key: ' ', code: 'Space', [modifier]: true })
    fireEvent.keyDown(complete(form), { key: 'Enter' })
    auth.signIn.mockReturnValue(new Promise(() => {}))
    mount('sign-in')
    expect(auth.signIn).toHaveBeenCalledOnce()
})

it('ends a Space press when Option changes the character before release', () => {
    const form = open('sign-in')
    const button = form.querySelector('button')!
    fireEvent.keyDown(button, { key: ' ', code: 'Space' })
    fireEvent.keyUp(button, { key: '\u00a0', code: 'Space', altKey: true })
    fireEvent.keyDown(complete(form), { key: 'Enter' })
    auth.signIn.mockReturnValue(new Promise(() => {}))
    mount('sign-in')
    expect(auth.signIn).toHaveBeenCalledOnce()
})
