import { readStoredAuthState } from '@/lib/supabase'
import { useUnsentFormUpdate } from '@/hooks/use-unsent-form-update'
import { useRef, useState } from 'react'
import { getErrorMessage } from '@/lib/shared/errors'
import { signIn } from '@/lib/auth'
import { useAuth } from '@/hooks/use-auth'
import { MISSING_FIELDS, SignInForm } from '@/components/auth/AuthForms'
import { useAuthRouteReady } from '@/components/auth/AuthHydrationFrame'

export default function SignInScreen() {
    const [email, setEmail] = useState('')
    const [password, setPassword] = useState('')
    const [loading, setLoading] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const submittingRef = useRef(false)
    useUnsentFormUpdate(Boolean(email || password), 'sign-in form')
    const { restorationStatus, loading: authLoading, session } = useAuth()
    const restorationNotice = authLoading ? null : restorationStatus === 'expired'
        ? 'Your session expired. Reconnect or sign in to continue.'
        : restorationStatus === 'unavailable'
            ? 'Your session cannot be checked. Reconnect or sign in to continue.'
            : restorationStatus === 'invalid' ? 'Sign in again to restore your session.' : null

    async function handleSignIn() {
        if (submittingRef.current) return
        if (!email || !password) {
            setError(MISSING_FIELDS)
            return
        }
        submittingRef.current = true
        setLoading(true)
        setError(null)
        try {
            await signIn(email.trim(), password)
            setEmail('')
            setPassword('')
        } catch (e) {
            setError(getErrorMessage(e) ?? 'Something went wrong.')
        } finally {
            submittingRef.current = false
            setLoading(false)
        }
    }

    useAuthRouteReady({
        path: '/sign-in', loading: authLoading && restorationStatus === 'missing', signedIn: !!session,
        guest: () => restorationStatus === 'missing' && readStoredAuthState().status === 'missing',
        setEmail, setPassword,
        missing: () => setError(MISSING_FIELDS), submit: handleSignIn,
    })

    return (
        <SignInForm
            email={email}
            password={password}
            loading={loading}
            error={error}
            restorationNotice={restorationNotice}
            setEmail={setEmail}
            setPassword={setPassword}
            onSubmit={handleSignIn}
        />
    )
}
