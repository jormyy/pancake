import type { ReactNode } from 'react'

/** The gallery renders without an AuthProvider: nobody is signed in. */
const value = { user: null, session: null, loading: false }

export function AuthProvider({ children }: { children: ReactNode }) {
    return children
}

export function useAuth() {
    return value as never
}
