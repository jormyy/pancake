import { MISSING_FIELDS, SignInForm, SignUpForm } from '@/components/auth/AuthForms'
import { AUTH_DOCUMENT_ID, type AuthDocumentElement } from '@/components/auth/AuthHydrationFrame'
import inputStyles from '@/components/ui/Input.module.css'
import { colors, spacing } from '@/constants/tokens'
import { holdPwaUpdate } from '@/lib/pwa-update-guard'

const ignoreChange = () => {}

// Runs before the entry module. Only intent lives on the document; values stay in the inputs.
function activate(form: AuthDocumentElement, path: string, focused: string, hold: typeof holdPwaUpdate) {
    const controller = new AbortController()
    const { signal } = controller
    let releaseHold: (() => void) | undefined
    const release = () => {
        controller.abort()
        form.startup?.resume?.()
        delete form.startup
        for (const input of form.querySelectorAll('input')) input.value = ''
        form.remove()
        releaseHold?.()
    }
    window.addEventListener('error', event => {
        if (!(event.target instanceof Element) || event.target instanceof HTMLScriptElement) release()
    }, { signal, capture: true })
    window.addEventListener('unhandledrejection', release, { signal })
    if (location.pathname !== path) return release()

    const inputs = [...form.querySelectorAll('input')]
    const password = form.querySelector<HTMLInputElement>('input[type=password]')!
    const button = form.querySelector('button')!
    const message = form.querySelector<HTMLElement>('[aria-live]')!
    message.style.display = 'none'
    const startup: NonNullable<AuthDocumentElement['startup']> = {
        path, release, submit: false, missing: false, pressing: false, composing: false,
    }
    form.startup = startup
    function syncHold() {
        if (inputs.some(input => input.value)) releaseHold ??= hold(path.slice(1) + ' form')
        else {
            releaseHold?.()
            releaseHold = undefined
        }
    }
    function pending(value: boolean) {
        startup.submit = value
        for (const input of inputs) input.readOnly = value
        button.disabled = value
        button.setAttribute('aria-disabled', String(value))
        button.setAttribute('aria-busy', String(value))
    }
    function cancel() { if (startup.submit) pending(false) }
    function submit() {
        if (startup.submit || startup.composing || location.pathname !== path) return
        startup.missing = inputs.some(input => !input.value)
        message.style.display = startup.missing ? '' : 'none'
        if (!startup.missing) {
            syncHold()
            pending(true)
        }
    }
    form.addEventListener('input', () => { cancel(); syncHold() })
    form.addEventListener('change', syncHold)
    for (const input of inputs) {
        input.addEventListener('focus', () => input.parentElement?.classList.add(focused))
        input.addEventListener('blur', () => input.parentElement?.classList.remove(focused))
    }
    form.addEventListener('compositionstart', () => { startup.composing = true })
    form.addEventListener('compositionend', () => { startup.composing = false; startup.resume?.() })
    form.addEventListener('pointerdown', event => { if (event.button === 0) startup.pressing = true })
    button.addEventListener('keydown', event => {
        if (event.key === ' ' && !event.ctrlKey && !event.metaKey && !event.altKey) startup.pressing = true
    })
    const endPress = () => { startup.pressing = false; startup.resume?.() }
    // Option held at release changes the key, not the code.
    window.addEventListener('keyup', event => { if (event.key === ' ' || event.code === 'Space') endPress() }, { signal })
    window.addEventListener('pointerup', endPress, { signal })
    window.addEventListener('pointercancel', endPress, { signal })
    window.addEventListener('contextmenu', endPress, { signal })
    // WebKit ends a native drag with neither pointerup nor pointercancel.
    window.addEventListener('dragstart', endPress, { signal })
    window.addEventListener('blur', endPress, { signal })
    window.addEventListener('pagehide', cancel, { signal })
    window.addEventListener('popstate', cancel, { signal })
    window.addEventListener('storage', event => {
        if (event.key === null || event.key.startsWith('sb-')) cancel()
    }, { signal })
    button.addEventListener('click', submit)
    password.addEventListener('keydown', event => {
        if (event.key !== 'Enter' || event.isComposing || event.defaultPrevented) return
        event.preventDefault()
        submit()
        setTimeout(() => password.blur(), 0)
    })
    const link = form.querySelector('a')!
    link.addEventListener('click', event => {
        if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
        event.preventDefault()
        cancel()
        location.replace(link.href)
    })
    syncHold()
    form.removeAttribute('inert')
    form.removeAttribute('aria-busy')
    form.style.visibility = ''
}

export function AuthDocumentForm({ pathname }: { pathname: string }) {
    if (pathname !== '/sign-in' && pathname !== '/sign-up') return null
    const fields = {
        email: '', password: '', loading: false, error: MISSING_FIELDS,
        setEmail: ignoreChange, setPassword: ignoreChange, onSubmit: ignoreChange,
    }
    // An externalized script would leave a network gap between painting the fields and arming them.
    const script = `(${activate.toString()})(document.getElementById('${AUTH_DOCUMENT_ID}'), '${pathname}', ${JSON.stringify(inputStyles.focused)}, ${holdPwaUpdate.toString()});`
    return (
        <>
            <div id={AUTH_DOCUMENT_ID} inert aria-busy style={{ visibility: 'hidden', position: 'fixed', inset: spacing.none, display: 'flex', flexDirection: 'column', backgroundColor: colors.bgScreen, zIndex: 1 }}>
                {pathname === '/sign-in'
                    ? <SignInForm {...fields} restorationNotice={null} />
                    : <SignUpForm {...fields} username="" displayName="" setUsername={ignoreChange} setDisplayName={ignoreChange} />}
            </div>
            <script type="text/javascript" dangerouslySetInnerHTML={{ __html: script }} />
        </>
    )
}
