import { notifyProfileUpdated, startNameSave, type NameSave } from '@/lib/profile-updates'
import { assertAccount } from '@/lib/session-fetch'
import { updateTeamName } from '@/lib/league'
import { assertMutationOnline, withPwaMutation } from '@/lib/shared/pwa-mutation'
import {
    supabase, captureLocalAuthSession, localAuthSessionMatches, invalidateLocalAuthSession, readStoredAuthState, readStoredSessionTokens,
    revokeDetachedSession, updateSessionPassword,
} from '@/lib/supabase'
import type { Profile } from '@/types/database'
import { waitForAuthInitialization } from '@/lib/auth-lock'
import { hasBlockingMutations } from '@/lib/cache/mutation-queue'
import { isRefusal } from '@/lib/shared/errors'
import { onSessionCachesCleared, sessionGeneration, sessionOwner } from '@/lib/session-cache-registry'

export async function signUp(
    email: string,
    password: string,
    username: string,
    displayName: string,
) {
    return withPwaMutation('signUp', async () => {
        const { prepareWebPushLogin, completeWebPushLogin } = await import('@/lib/web-push')
        const pushIntent = await prepareWebPushLogin()
        const { data, error } = await supabase.auth.signUp({
            email,
            password,
            options: { data: { username, display_name: displayName } },
        })
        if (error) throw error
        if (data.session) await completeWebPushLogin(pushIntent, data.session.user.id)
        return data
    })
}

export async function signIn(email: string, password: string) {
    return withPwaMutation('signIn', async () => {
        const { prepareWebPushLogin, completeWebPushLogin } = await import('@/lib/web-push')
        const pushIntent = await prepareWebPushLogin()
        const { data, error } = await supabase.auth.signInWithPassword({ email, password })
        if (error) throw error
        if (data.session) await completeWebPushLogin(pushIntent, data.session.user.id)
        return data
    })
}

export async function signOut({ discardConfirmed = false }: { discardConfirmed?: boolean } = {}) {
    return withPwaMutation('signOut', async () => {
        const owner = sessionOwner()
        const generation = sessionGeneration()
        const expected = captureLocalAuthSession()

        const tokens = readStoredSessionTokens()
        const stillCurrent = () => sessionOwner() === owner && sessionGeneration() === generation
            && (!expected.session || expected.session.user.id === owner) && localAuthSessionMatches(expected)
        if (!stillCurrent()) throw new Error('Your account changed. Please retry.')

        // Another tab can save work while either lock is pending. Only ask after both are released.
        let needsDiscardConfirmation = false
        const canClear = () => {
            if (!stillCurrent()) return false
            needsDiscardConfirmation = !discardConfirmed && !!owner && hasBlockingMutations(owner)
            return !needsDiscardConfirmation
        }
        if (!(await invalidateLocalAuthSession(expected, canClear))) {
            if (needsDiscardConfirmation && stillCurrent()) return { needsDiscardConfirmation }
            throw new Error('Your account changed. Please retry.')
        }
        const cleanupGeneration = sessionGeneration()
        const cleanupCurrent = () => sessionOwner() === null && sessionGeneration() === cleanupGeneration
        try {
            const { error: startupError } = await waitForAuthInitialization(supabase.auth.initialize())
            if (startupError) console.warn('Session startup failed during sign-out.', startupError)

            await supabase.auth.signOut({ scope: 'local' })
        } catch (error) {
            console.warn('Local sign-out cleanup failed.', error)
        }

        let pushHandled = false
        const detachPush = async (accessToken: string | null) => {
            if (!owner || pushHandled) return
            pushHandled = true
            try {
                const { detachWebPushFromAccount } = await import('@/lib/web-push')
                await detachWebPushFromAccount({ ownerId: owner, accessToken }, cleanupCurrent)
            } catch (error) {
                console.warn('Web push detach failed.', error)
            }
        }

        let serverSignOutConfirmed = !tokens
        if (tokens) {
            try {
                serverSignOutConfirmed = await revokeDetachedSession(tokens, detachPush)
                if (!serverSignOutConfirmed) console.warn('Server sign-out could not be confirmed.')
            } catch (error) {
                console.warn('Server sign-out could not be confirmed.', error)
            }
        }
        await detachPush(null)
        return { serverSignOutConfirmed }
    })
}

const PASSWORD_UNCHECKED = 'We could not check your current password. Check your connection and try again.'

export async function changePassword(currentPassword: string, newPassword: string) {
    return withPwaMutation('changePassword', async () => {
        const account = sessionOwner()
        // Another tab can sign in as someone else before any of these requests, and the shared client would then act for them.
        const assertCurrent = () => {
            const { session, refreshIdentity } = readStoredAuthState()
            if (!account || sessionOwner() !== account || (session?.user.id ?? refreshIdentity?.userId) !== account) {
                throw new Error('Your account changed. Please retry.')
            }
        }
        const { data: userData, error: userErr } = await supabase.auth.getUser()
        const email = userData.user?.email
        if (userErr && !isRefusal(userErr.status ?? 0)) throw new Error(PASSWORD_UNCHECKED)
        if (userErr || !email) throw new Error('You must be signed in to change your password.')
        if (userData.user.id !== account) throw new Error('Your account changed. Please retry.')
        assertCurrent()

        const { data: login, error: reauthError } = await supabase.auth.signInWithPassword({ email, password: currentPassword })
        assertCurrent()
        if (reauthError) throw new Error(isRefusal(reauthError.status ?? 0) ? 'Your current password is incorrect.' : PASSWORD_UNCHECKED)

        await updateSessionPassword(login.session, newPassword, assertCurrent)
    })
}

type ProfileRead = {
    value?: Profile
    at: number
    pending?: Promise<Profile>
    request?: symbol
    patches: { display_name?: string; avatar_url?: string }
}
const profileReads = new Map<string, ProfileRead>()
onSessionCachesCleared(() => profileReads.clear())

export function getProfile(userId: string, options: { force?: boolean } = {}): Promise<Profile> {
    let entry = profileReads.get(userId)
    if (!entry) {
        entry = { at: 0, patches: {} }
        profileReads.set(userId, entry)
    }
    if (entry.pending) return entry.pending
    if (!options.force && entry.value && Date.now() - entry.at < 15_000) return Promise.resolve(entry.value)
    const captured = entry
    captured.patches = {}
    const request = Symbol('profile')
    captured.request = request
    const task: Promise<Profile> = (async () => {
        const { data, error } = await supabase
            .from('profiles')
            .select('id, username, display_name, avatar_url, created_at, updated_at')
            .eq('id', userId)
            .single<Profile>()
        if (error) throw error
        const value = { ...data, ...captured.patches }
        if (profileReads.get(userId) === captured && captured.request === request) {
            captured.value = value
            captured.at = Date.now()
        }
        return value
    })()
    captured.pending = task
    const clear = () => { if (captured.pending === task) captured.pending = undefined }
    void task.then(clear, clear)
    return task
}

export function suspendProfileRead(userId: string): void {
    const entry = profileReads.get(userId)
    if (entry) {
        entry.pending = undefined
        entry.request = undefined
        entry.at = 0
    }
}

function publishSavedProfile(userId: string, updates: ProfileRead['patches'], generation: number, save: NameSave): void {
    if (sessionGeneration() !== generation) return
    const entry = profileReads.get(userId)
    if (entry) {
        if (entry.pending) entry.patches = { ...entry.patches, ...updates }
        if (entry.value) entry.value = { ...entry.value, ...updates }
    }
    notifyProfileUpdated(userId, updates, save)
}

export async function updateProfile(userId: string, updates: { display_name?: string; avatar_url?: string }) {
    return withPwaMutation('updateProfile', async () => {
        const generation = sessionGeneration()
        const save = startNameSave(userId)
        const { error } = await supabase
            .from('profiles')
            .update({ ...updates, updated_at: new Date().toISOString() })
            .eq('id', userId)
        if (error) throw error
        publishSavedProfile(userId, updates, generation, save)
    })
}

/** Stores both names or neither, unless the database predates the shared write. */
export async function saveProfileNames(userId: string, displayName: string, team?: { memberId: string; name: string }) {
    return withPwaMutation('saveProfileNames', async () => {
        assertMutationOnline()
        // The function saves to whoever signed the request, so the account cannot come from its arguments.
        assertAccount(userId)
        const generation = sessionGeneration()
        const save = startNameSave(userId)
        const { error } = await supabase.rpc('save_profile_names_atomic', {
            p_display_name: displayName, p_member_id: team?.memberId, p_team_name: team?.name,
        })
        // The app can reach a phone before the function reaches the database, or outlive its removal, when
        // the API answers 42883 until it reloads its schema. The older writes run one at a time because
        // together they contend for the same league rows.
        if (error?.code === 'PGRST202' || error?.code === '42883') {
            await updateProfile(userId, { display_name: displayName })
            if (!team) return
            try {
                await updateTeamName(team.memberId, team.name)
            } catch (cause) {
                throw new Error('Your display name was saved. Your team name was not. Try again.', { cause })
            }
            return
        }
        if (error) throw error
        publishSavedProfile(userId, { display_name: displayName }, generation, save)
    })
}

type AvatarAsset = {
    uri: string
    width: number
    height: number
    mimeType?: string | null
    fileSize?: number | null
}

const AVATAR_TYPES = new Map([
    ['image/jpeg', 'jpg'],
    ['image/png', 'png'],
    ['image/webp', 'webp'],
])
const MAX_AVATAR_BYTES = 5 * 1024 * 1024

export async function uploadAvatar(userId: string, asset: AvatarAsset): Promise<string> {
    return withPwaMutation('uploadAvatar', async () => {

        if (!Number.isFinite(asset.width) || asset.width <= 0
            || !Number.isFinite(asset.height) || asset.height <= 0) {
            throw new Error('Could not read the selected image. Choose another photo.')
        }
        const response = await fetch(asset.uri)
        if (!response.ok) throw new Error('Could not read the selected image.')
        const blob = await response.blob()
        const contentType = (blob.type || asset.mimeType || '').toLowerCase()
        const extension = AVATAR_TYPES.get(contentType)
        if (!extension) throw new Error('Choose a JPEG, PNG, or WebP image.')
        const byteLength = blob.size || asset.fileSize || 0
        if (byteLength > MAX_AVATAR_BYTES) throw new Error('Choose an image smaller than 5 MB.')

        const path = `${userId}/avatar.${extension}`

        const { error } = await supabase.storage
            .from('avatars')
            .upload(path, blob, { upsert: true, contentType })
        if (error) throw error

        const { data: { publicUrl } } = supabase.storage.from('avatars').getPublicUrl(path)

        const bustUrl = `${publicUrl}?t=${Date.now()}`
        await updateProfile(userId, { avatar_url: bustUrl })
        return bustUrl
    })
}
