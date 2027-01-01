import { spacing } from '@/constants/tokens'
import { createContext, type PropsWithChildren, useContext, useLayoutEffect, useReducer, useRef, useState } from 'react'

export const AUTH_DOCUMENT_ID = 'pancake-auth-document'

const AuthRouteReady = createContext<(() => void) | null>(null)
const frameStyle = { flex: 1, display: 'flex', flexDirection: 'column' as const, minHeight: 0, position: 'relative' as const }

export type AuthDocumentElement = HTMLElement & {
    startup?: {
        path: string
        release: () => void
        resume?: () => void
        submit: boolean
        missing: boolean
        pressing: boolean
        composing: boolean
    }
}

function documentForm() {
    return document.getElementById(AUTH_DOCUMENT_ID) as AuthDocumentElement | null
}

function releaseDocument() {
    const form = documentForm()
    if (form?.startup) form.startup.release()
    else form?.remove()
}

type LiveForm = {
    path: '/sign-in' | '/sign-up'
    loading: boolean
    signedIn: boolean
    guest: () => boolean
    setEmail: (text: string) => void
    setPassword: (text: string) => void
    setUsername?: (text: string) => void
    setDisplayName?: (text: string) => void
    missing: () => void
    submit: () => void
}

const controls = 'input, button, a'

export function useAuthRouteReady(live?: LiveForm) {
    const ready = useContext(AuthRouteReady)
    const [attempt, retry] = useReducer(value => value + 1, 0)
    const handoff = useRef<{ focus: number; start: number | null; end: number | null; scroll: number; submit: boolean } | null>(null)
    useLayoutEffect(() => {
        // This commit has the controlled values and the unsent-form update hold. Never replay
        // an event against the previous render's empty fields or a newly restored account.
        if (handoff.current && live && !ready) {
            const { focus, start, end, scroll, submit } = handoff.current
            handoff.current = null
            if (location.pathname !== live.path || live.signedIn) return
            const scroller = document.querySelector<HTMLElement>('[data-auth-scroll]')
            if (scroller) scroller.scrollTop = scroll
            const target = scroller?.querySelectorAll<HTMLElement>(controls)[focus]
            target?.focus({ preventScroll: true })
            if (target instanceof HTMLInputElement && start !== null && end !== null) target.setSelectionRange(start, end)
            if (submit && !live.loading && live.guest()) live.submit()
            return
        }
        if (!ready) return
        const form = documentForm()
        const startup = form?.startup
        if (!live || !form || !startup || live.signedIn || startup.path !== live.path || location.pathname !== live.path) return ready()
        if (live.loading) return
        // Wait for the click following pointerup or Space, and for the IME's final input.
        if (startup.pressing || startup.composing) {
            let frame: number | undefined
            startup.resume = () => { frame ??= requestAnimationFrame(() => retry()) }
            return () => {
                delete startup.resume
                if (frame !== undefined) cancelAnimationFrame(frame)
            }
        }
        const active = document.activeElement
        const field = active instanceof HTMLInputElement ? active : null
        const value = (label: string) => form.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!.value
        live.setEmail(value('Email'))
        live.setPassword(value('Password'))
        live.setUsername?.(value('Username').toLowerCase())
        live.setDisplayName?.(value('Display name'))
        if (startup.missing) live.missing()
        handoff.current = {
            focus: [...form.querySelectorAll(controls)].findIndex(n => n === active),
            start: field?.selectionStart ?? null, end: field?.selectionEnd ?? null,
            scroll: form.querySelector('[data-auth-scroll]')?.scrollTop ?? 0, submit: startup.submit,
        }
        ready()
    }, [ready, live, attempt])
}

export function AuthHydrationFrame({ route, children }: PropsWithChildren<{ route: string | null }>) {
    const [initialRoute] = useState(() => route === 'sign-in' || route === 'sign-up' ? route : null)
    const [hasDocument] = useState(() => typeof document === 'undefined' || !!document.getElementById(AUTH_DOCUMENT_ID))
    const [ready, setReady] = useState(false)
    const [markReady] = useState(() => () => setReady(true))
    const pending = hasDocument && !ready && initialRoute !== null && route === initialRoute
    useLayoutEffect(() => {
        if (initialRoute === null) return
        if (!pending) releaseDocument()
        return releaseDocument
    }, [pending, initialRoute])
    return (
        <AuthRouteReady.Provider value={pending ? markReady : null}>
            <div style={{ ...frameStyle, visibility: pending ? 'hidden' : undefined }} aria-busy={pending} inert={pending}>
                <div style={{ ...frameStyle, ...(pending ? { position: 'absolute' as const, inset: spacing.none } : {}) }}>
                    {children}
                </div>
            </div>
        </AuthRouteReady.Provider>
    )
}
