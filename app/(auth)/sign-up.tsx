import { useAuth } from '@/hooks/use-auth'
import { readStoredAuthState } from '@/lib/supabase'
import { useUnsentFormUpdate } from '@/hooks/use-unsent-form-update'
import { useRef, useState } from 'react'
import { getErrorMessage } from '@/lib/shared/errors'
import { signUp } from '@/lib/auth'
import { MISSING_FIELDS, SignUpForm } from '@/components/auth/AuthForms'
import { useAuthRouteReady } from '@/components/auth/AuthHydrationFrame'

export default function SignUpScreen() {
    const [email, setEmail] = useState('')
    const [password, setPassword] = useState('')
    const [username, setUsername] = useState('')
    const [displayName, setDisplayName] = useState('')
    const [loading, setLoading] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const submittingRef = useRef(false)
    useUnsentFormUpdate(Boolean(email || password || username || displayName), 'sign-up form')

    const { restorationStatus, loading: authLoading, session } = useAuth()

    async function handleSignUp() {
        if (submittingRef.current) return
        if (!email || !password || !username || !displayName) {
            setError(MISSING_FIELDS)
            return
        }
        if (password.length < 8) {
            setError('Password must be at least 8 characters.')
            return
        }
        if (!/^[a-z0-9_]+$/.test(username)) {
            setError('Username can only contain lowercase letters, numbers, and underscores.')
            return
        }
        submittingRef.current = true
        setLoading(true)
        setError(null)
        try {
            await signUp(email.trim(), password, username.trim(), displayName.trim())
            setEmail('')
            setPassword('')
            setUsername('')
            setDisplayName('')
        } catch (e) {
            setError(getErrorMessage(e) ?? 'Something went wrong.')
        } finally {
            submittingRef.current = false
            setLoading(false)
        }
    }

    useAuthRouteReady({
        path: '/sign-up', loading: authLoading && restorationStatus === 'missing', signedIn: !!session,
        guest: () => restorationStatus === 'missing' && readStoredAuthState().status === 'missing',
        setEmail, setPassword, setUsername, setDisplayName,
        missing: () => setError(MISSING_FIELDS), submit: handleSignUp,
    })

    return (
        <SignUpForm
            email={email}
            password={password}
            username={username}
            displayName={displayName}
            loading={loading}
            error={error}
            setEmail={setEmail}
            setPassword={setPassword}
            setUsername={setUsername}
            setDisplayName={setDisplayName}
            onSubmit={handleSignUp}
        />
    )
}
