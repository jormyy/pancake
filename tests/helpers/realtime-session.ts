import { RealtimeClient } from '@supabase/supabase-js'
import { setSessionOwner } from '@/lib/session-cache-registry'
import { authSession, fixtureProject, inspectFixtureSession } from './auth-session'

export const session = authSession('league-manager')
export const readStoredAuthState = () => inspectFixtureSession(session)
export const realtime = new RealtimeClient(`${fixtureProject}/realtime/v1`, { params: { apikey: 'local' } })
setSessionOwner(session.user.id)
await realtime.setAuth(session.access_token)
